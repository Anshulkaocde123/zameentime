from __future__ import annotations

import io
import json
import tempfile
from collections.abc import Iterable, Mapping
from pathlib import Path, PurePosixPath
from typing import Any

import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from rasterio.crs import CRS
from rasterio.enums import Resampling
from rasterio.transform import Affine
from rasterio.warp import calculate_default_transform, reproject
from rasterio.windows import Window
from scipy.ndimage import label

from backend.core.config import CALIBRATION_POINTS
from backend.core.grid import BENGALURU_GRID, CanonicalGrid
from backend.core.physics import wilson_interval
from backend.core.worker_logic import GDAL_ENV
from backend.lambdas._aws import (
    get_dynamodb_resource,
    get_s3_client,
    require_env,
    to_dynamodb_safe,
    utc_now_iso,
)

HYDROLOGICAL_YEARS: tuple[int, ...] = (2023, 2024, 2025, 2026)
MIN_PROCESSED_SCENES: int = 30
MAX_FAILED_SCENE_RATIO: float = 0.25
_EIGHT_CONNECTED = np.ones((3, 3), dtype=bool)

OVERLAY_NAMES: tuple[str, ...] = (
    "seasonal_expansion",
    "permanent_water",
    "insufficient_data",
    "rgb_dry_best",
    "rgb_monsoon_best",
)


def master_band_names(years: tuple[int, ...] = HYDROLOGICAL_YEARS) -> tuple[str, ...]:
    """Return the ordered 12 band names for ``master_atlas.tif``."""
    names: list[str] = [
        "monsoon_water_count",
        "monsoon_valid_count",
        "dry_water_count",
        "dry_valid_count",
    ]
    for year in years:
        names.append(f"{year}_monsoon_water")
        names.append(f"{year}_monsoon_valid")
    return tuple(names)


def reduce_mask_arrays(
    masks: Iterable[tuple[int, str, np.ndarray, np.ndarray]],
    grid: CanonicalGrid,
    years: tuple[int, ...] = HYDROLOGICAL_YEARS,
) -> dict[str, np.ndarray]:
    """Accumulate per-scene ``(water, valid)`` masks via commutative monoid summation."""
    year_set = set(years)
    accum: dict[str, np.ndarray] = {
        "monsoon_water": np.zeros(grid.shape, dtype=np.uint32),
        "monsoon_valid": np.zeros(grid.shape, dtype=np.uint32),
        "dry_water": np.zeros(grid.shape, dtype=np.uint32),
        "dry_valid": np.zeros(grid.shape, dtype=np.uint32),
    }
    for year in years:
        accum[f"{year}_monsoon_water"] = np.zeros(grid.shape, dtype=np.uint32)
        accum[f"{year}_monsoon_valid"] = np.zeros(grid.shape, dtype=np.uint32)

    for year, season, water, valid in masks:
        if water.shape != grid.shape or valid.shape != grid.shape:
            raise ValueError(
                f"Mask shape mismatch for {year}/{season}: "
                f"water={water.shape}, valid={valid.shape}, expected={grid.shape}"
            )
        w_u32 = water.astype(np.uint32, copy=False)
        v_u32 = valid.astype(np.uint32, copy=False)

        if season == "monsoon":
            accum["monsoon_water"] += w_u32
            accum["monsoon_valid"] += v_u32
            if year in year_set:
                accum[f"{year}_monsoon_water"] += w_u32
                accum[f"{year}_monsoon_valid"] += v_u32
        elif season == "dry":
            accum["dry_water"] += w_u32
            accum["dry_valid"] += v_u32
        else:
            raise ValueError(f"Unsupported season {season!r}")

    max_u16 = np.iinfo(np.uint16).max
    out: dict[str, np.ndarray] = {}
    for key, arr in accum.items():
        if arr.size and int(arr.max()) > max_u16:
            raise OverflowError(f"Count overflow in {key}: max={int(arr.max())} > {max_u16}")
        out[key] = arr.astype(np.uint16)
    return out


def write_master_cog(
    out_path: Path,
    bands: Mapping[str, np.ndarray],
    grid: CanonicalGrid,
    years: tuple[int, ...] = HYDROLOGICAL_YEARS,
) -> Path:
    """Write the 12-band tiled DEFLATE Master GeoTIFF with explicit band descriptions."""
    band_arrays: list[np.ndarray] = [
        bands["monsoon_water"],
        bands["monsoon_valid"],
        bands["dry_water"],
        bands["dry_valid"],
    ]
    for year in years:
        band_arrays.append(bands[f"{year}_monsoon_water"])
        band_arrays.append(bands[f"{year}_monsoon_valid"])

    descriptions = master_band_names(years)
    if len(band_arrays) != len(descriptions):
        raise AssertionError("Master COG band array count must match descriptions")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        out_path,
        "w",
        driver="GTiff",
        height=grid.height,
        width=grid.width,
        count=len(band_arrays),
        dtype="uint16",
        crs=grid.crs,
        transform=grid.transform,
        tiled=True,
        blockxsize=256,
        blockysize=256,
        compress="DEFLATE",
    ) as dst:
        for idx, (arr, desc) in enumerate(zip(band_arrays, descriptions, strict=True), start=1):
            dst.write(arr.astype(np.uint16, copy=False), idx)
            dst.set_band_description(idx, desc)
        dst.build_overviews([2, 4, 8], Resampling.nearest)
        dst.update_tags(ns="rio_overview", resampling="nearest")

    return out_path


def compute_web_mercator_grid(
    grid: CanonicalGrid,
) -> tuple[CRS, Affine, int, int, dict[str, list[float]]]:
    """Compute aligned EPSG:3857 target transform/dimensions and 4 WGS84 ``[lon, lat]`` corners."""
    dst_crs = CRS.from_epsg(3857)
    dst_transform, dst_width, dst_height = calculate_default_transform(
        grid.crs,
        dst_crs,
        grid.width,
        grid.height,
        *grid.bounds_utm,
    )
    min_x, max_y = dst_transform @ (0, 0)
    max_x, min_y = dst_transform @ (dst_width, dst_height)

    transformer = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
    tl_lon, tl_lat = transformer.transform(min_x, max_y)
    tr_lon, tr_lat = transformer.transform(max_x, max_y)
    br_lon, br_lat = transformer.transform(max_x, min_y)
    bl_lon, bl_lat = transformer.transform(min_x, min_y)

    corners = {
        "top_left": [round(float(tl_lon), 7), round(float(tl_lat), 7)],
        "top_right": [round(float(tr_lon), 7), round(float(tr_lat), 7)],
        "bottom_right": [round(float(br_lon), 7), round(float(br_lat), 7)],
        "bottom_left": [round(float(bl_lon), 7), round(float(bl_lat), 7)],
    }
    return dst_crs, dst_transform, int(dst_width), int(dst_height), corners


def warp_rgba_to_3857(
    rgba_utm: np.ndarray,
    grid: CanonicalGrid,
    dst_crs: CRS,
    dst_transform: Affine,
    dst_width: int,
    dst_height: int,
    rgb_resampling: Resampling = Resampling.nearest,
) -> np.ndarray:
    """Warp a ``(H, W, 4)`` uint8 RGBA image from ``grid.crs`` to ``EPSG:3857``."""
    if rgba_utm.shape != (grid.height, grid.width, 4):
        raise ValueError(
            f"Expected RGBA shape {(grid.height, grid.width, 4)}, got {rgba_utm.shape}"
        )

    src_chw = np.transpose(rgba_utm.astype(np.uint8, copy=False), (2, 0, 1))
    dst_chw = np.zeros((4, dst_height, dst_width), dtype=np.uint8)
    for band_idx in range(4):
        resamp = rgb_resampling if band_idx < 3 else Resampling.nearest
        reproject(
            source=src_chw[band_idx],
            destination=dst_chw[band_idx],
            src_transform=grid.transform,
            src_crs=grid.crs,
            dst_transform=dst_transform,
            dst_crs=dst_crs,
            resampling=resamp,
        )
    return np.transpose(dst_chw, (1, 2, 0))


def _encode_png(rgba: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG")
    return buf.getvalue()


def _compute_seasonal_frequencies(
    bands: Mapping[str, np.ndarray],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    m_water = bands["monsoon_water"].astype(np.float32)
    m_valid = bands["monsoon_valid"]
    d_water = bands["dry_water"].astype(np.float32)
    d_valid = bands["dry_valid"]

    m_freq = np.where(m_valid > 0, m_water / np.maximum(m_valid, 1), np.float32(0.0))
    d_freq = np.where(d_valid > 0, d_water / np.maximum(d_valid, 1), np.float32(0.0))
    return m_freq, m_valid, d_freq, d_valid


def _apply_ramp_segment(
    mask: np.ndarray,
    d: np.ndarray,
    d_lo: float,
    d_hi: float,
    rgb_lo: tuple[float, float, float],
    rgb_hi: tuple[float, float, float],
    alpha_lo: float,
    alpha_hi: float,
    r: np.ndarray,
    g: np.ndarray,
    b: np.ndarray,
    a: np.ndarray,
) -> None:
    if not np.any(mask):
        return
    u = np.clip((d[mask] - d_lo) / (d_hi - d_lo), 0.0, 1.0)
    r[mask] = rgb_lo[0] + (rgb_hi[0] - rgb_lo[0]) * u
    g[mask] = rgb_lo[1] + (rgb_hi[1] - rgb_lo[1]) * u
    b[mask] = rgb_lo[2] + (rgb_hi[2] - rgb_lo[2]) * u
    a[mask] = alpha_lo + (alpha_hi - alpha_lo) * u


def render_overlay_rgba_utm(bands: Mapping[str, np.ndarray]) -> dict[str, np.ndarray]:
    """Render thematic RGBA overlays on the canonical UTM grid."""
    m_freq, m_valid, d_freq, d_valid = _compute_seasonal_frequencies(bands)
    m_water = bands["monsoon_water"]
    h, w = m_valid.shape

    # 1. Seasonal expansion heatmap: suppress single-pass / low-delta urban noise
    # (delta < 0.12 OR monsoon_water < 2 OR monsoon_valid < 2 -> alpha 0),
    # then progressive ramp: cyan (0.12..0.25) -> amber (0.25..0.45) -> crimson/coral (>= 0.45).
    delta = np.round(
        np.maximum(0.0, m_freq.astype(np.float64) - d_freq.astype(np.float64)),
        6,
    )
    visible = (m_valid >= 2) & (m_water >= 2) & (delta >= 0.12)
    seasonal_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    if np.any(visible):
        d = delta[visible].astype(np.float32)
        r = np.empty_like(d, dtype=np.float32)
        g = np.empty_like(d, dtype=np.float32)
        b = np.empty_like(d, dtype=np.float32)
        a = np.empty_like(d, dtype=np.float32)

        _apply_ramp_segment(
            d < 0.25,
            d,
            0.12,
            0.25,
            (0.0, 205.0, 255.0),
            (34.0, 229.0, 255.0),
            90.0,
            185.0,
            r,
            g,
            b,
            a,
        )
        _apply_ramp_segment(
            (d >= 0.25) & (d < 0.45),
            d,
            0.25,
            0.45,
            (255.0, 196.0, 20.0),
            (249.0, 115.0, 22.0),
            185.0,
            230.0,
            r,
            g,
            b,
            a,
        )
        _apply_ramp_segment(
            d >= 0.45,
            d,
            0.45,
            1.0,
            (244.0, 63.0, 94.0),
            (220.0, 20.0, 60.0),
            235.0,
            255.0,
            r,
            g,
            b,
            a,
        )

        seasonal_rgba[visible, 0] = np.round(r).astype(np.uint8)
        seasonal_rgba[visible, 1] = np.round(g).astype(np.uint8)
        seasonal_rgba[visible, 2] = np.round(b).astype(np.uint8)
        seasonal_rgba[visible, 3] = np.round(a).astype(np.uint8)

    # 2. Permanent water: deep cobalt blue where dry_freq >= 0.5 and dry_valid >= 2.
    perm_mask = (d_valid >= 2) & (d_freq >= 0.5)
    permanent_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    permanent_rgba[perm_mask] = (0, 71, 171, 220)

    # 3. Insufficient data: translucent gray where monsoon_valid < 2.
    insuff_mask = m_valid < 2
    insufficient_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    insufficient_rgba[insuff_mask] = (128, 128, 128, 140)

    return {
        "seasonal_expansion": seasonal_rgba,
        "permanent_water": permanent_rgba,
        "insufficient_data": insufficient_rgba,
    }


def render_visual_rgb_3857(
    visual_href: str | None,
    grid: CanonicalGrid,
    dst_crs: CRS,
    dst_transform: Affine,
    dst_width: int,
    dst_height: int,
) -> np.ndarray:
    """Read public Sentinel-2 visual RGB COG under scoped GDAL_ENV and warp to EPSG:3857."""
    if not visual_href:
        return np.zeros((dst_height, dst_width, 4), dtype=np.uint8)

    with rasterio.Env(**GDAL_ENV):
        with rasterio.open(visual_href) as src:
            if src.crs == grid.crs:
                win = grid.window_in_raster(src.transform)
                rgb_utm = src.read(
                    [1, 2, 3],
                    window=win,
                    out_shape=(3, grid.height, grid.width),
                    boundless=True,
                    fill_value=0,
                    resampling=Resampling.bilinear,
                )
                alpha_utm = np.where(
                    (rgb_utm[0] > 0) | (rgb_utm[1] > 0) | (rgb_utm[2] > 0),
                    np.uint8(255),
                    np.uint8(0),
                )
                rgba_utm = np.empty((grid.height, grid.width, 4), dtype=np.uint8)
                rgba_utm[..., :3] = np.transpose(rgb_utm, (1, 2, 0)).astype(
                    np.uint8, copy=False
                )
                rgba_utm[..., 3] = alpha_utm
                return warp_rgba_to_3857(
                    rgba_utm,
                    grid,
                    dst_crs,
                    dst_transform,
                    dst_width,
                    dst_height,
                    rgb_resampling=Resampling.bilinear,
                )

            dst_rgb = np.zeros((3, dst_height, dst_width), dtype=np.uint8)
            for idx in range(3):
                reproject(
                    source=rasterio.band(src, idx + 1),
                    destination=dst_rgb[idx],
                    src_transform=src.transform,
                    src_crs=src.crs,
                    dst_transform=dst_transform,
                    dst_crs=dst_crs,
                    resampling=Resampling.bilinear,
                )
            alpha = np.where(
                (dst_rgb[0] > 0) | (dst_rgb[1] > 0) | (dst_rgb[2] > 0),
                np.uint8(255),
                np.uint8(0),
            )
            out = np.empty((dst_height, dst_width, 4), dtype=np.uint8)
            out[..., :3] = np.transpose(dst_rgb, (1, 2, 0))
            out[..., 3] = alpha
            return out


def extract_hotspots(
    bands: Mapping[str, np.ndarray],
    grid: CanonicalGrid,
    min_delta: float = 0.25,
    min_valid: int = 2,
    min_pixels: int = 20,
    top_n: int = 15,
) -> list[dict[str, Any]]:
    """Extract top seasonal water / lake-fringe hotspot components ranked by area (ha)."""
    m_freq, m_valid, d_freq, _ = _compute_seasonal_frequencies(bands)
    delta = m_freq - d_freq
    candidate = (m_valid >= min_valid) & (delta >= min_delta)

    labeled, num_features = label(candidate, structure=_EIGHT_CONNECTED)
    if num_features == 0:
        return []

    counts = np.bincount(labeled.ravel())
    qualifying = [
        (int(comp_id), int(counts[comp_id]))
        for comp_id in range(1, num_features + 1)
        if counts[comp_id] >= min_pixels
    ]
    qualifying.sort(key=lambda pair: (-pair[1], pair[0]))
    qualifying = qualifying[:top_n]

    ha_per_pixel = (grid.resolution * grid.resolution) / 10000.0
    m_water = bands["monsoon_water"]

    hotspots: list[dict[str, Any]] = []
    for rank, (comp_id, px_count) in enumerate(qualifying, start=1):
        comp_mask = labeled == comp_id
        rows, cols = np.nonzero(comp_mask)
        centroid_lat, centroid_lon = grid.rowcol_to_latlon(
            float(rows.mean()), float(cols.mean())  # type: ignore[arg-type]
        )
        _, ci_low, ci_high = wilson_interval(
            int(m_water[comp_mask].sum()),
            int(m_valid[comp_mask].sum()),
        )
        hotspots.append(
            {
                "id": f"hotspot-{rank:02d}",
                "centroid_lat": round(centroid_lat, 6),
                "centroid_lon": round(centroid_lon, 6),
                "area_hectares": round(px_count * ha_per_pixel, 4),
                "mean_monsoon_freq": round(float(m_freq[comp_mask].mean()), 4),
                "mean_dry_freq": round(float(d_freq[comp_mask].mean()), 4),
                "mean_seasonal_delta": round(float(delta[comp_mask].mean()), 4),
                "wilson_ci_low": round(ci_low, 4),
                "wilson_ci_high": round(ci_high, 4),
                "mean_valid_passes": round(float(m_valid[comp_mask].mean()), 2),
            }
        )
    return hotspots


def sample_calibration_points_from_cog(
    cog_path: Path,
    grid: CanonicalGrid,
    years: tuple[int, ...] = HYDROLOGICAL_YEARS,
) -> dict[str, dict[str, Any]]:
    """Sample all ``CALIBRATION_POINTS`` directly from the finalized 12-band Master COG."""
    results: dict[str, dict[str, Any]] = {}
    with rasterio.open(cog_path) as src:
        for name, (lat, lon) in CALIBRATION_POINTS.items():
            row, col = grid.latlon_to_rowcol(lat, lon)
            if not grid.contains_rowcol(row, col):
                raise ValueError(f"Calibration point {name} ({row}, {col}) outside grid")
            vals = src.read(window=Window(col, row, 1, 1))[:, 0, 0]
            m_water, m_valid = int(vals[0]), int(vals[1])
            d_water, d_valid = int(vals[2]), int(vals[3])

            m_freq, m_lo, m_hi = wilson_interval(m_water, m_valid)
            d_freq, d_lo, d_hi = wilson_interval(d_water, d_valid)

            yearly_monsoon: dict[str, dict[str, float | int]] = {}
            for idx, year in enumerate(years):
                yw = int(vals[4 + 2 * idx])
                yv = int(vals[5 + 2 * idx])
                yf, _, _ = wilson_interval(yw, yv)
                yearly_monsoon[str(year)] = {
                    "water": yw,
                    "valid": yv,
                    "freq": round(yf, 4),
                }

            results[name] = {
                "lat": lat,
                "lon": lon,
                "row": row,
                "col": col,
                "monsoon_water_count": m_water,
                "monsoon_valid_count": m_valid,
                "monsoon_freq": round(m_freq, 4),
                "monsoon_wilson_ci": [round(m_lo, 4), round(m_hi, 4)],
                "dry_water_count": d_water,
                "dry_valid_count": d_valid,
                "dry_freq": round(d_freq, 4),
                "dry_wilson_ci": [round(d_lo, 4), round(d_hi, 4)],
                "seasonal_delta": round(m_freq - d_freq, 4),
                "yearly_monsoon": yearly_monsoon,
            }
    return results


def _list_s3_keys(s3: Any, bucket: str, prefix: str) -> list[str]:
    keys: list[str] = []
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
        for obj in page.get("Contents", []):
            keys.append(str(obj["Key"]))
    return keys


def _read_s3_json(s3: Any, bucket: str, key: str) -> Any:
    resp = s3.get_object(Bucket=bucket, Key=key)
    return json.loads(resp["Body"].read().decode("utf-8"))


def _parse_worker_item(item: Any) -> dict[str, Any]:
    if isinstance(item, dict) and "Output" in item:
        raw_out = item["Output"]
        return json.loads(raw_out) if isinstance(raw_out, str) else dict(raw_out)
    if isinstance(item, dict):
        return item
    raise ValueError(f"Unexpected ResultWriter entry type: {type(item).__name__}")


def _load_map_results(
    s3: Any,
    bucket: str,
    run_id: str,
    event: Mapping[str, Any],
) -> tuple[list[dict[str, Any]], int]:
    """Parse Step Functions Distributed Map ResultWriter manifest + SUCCEEDED/FAILED files."""
    rw_details = event.get("map_result", {}).get("ResultWriterDetails", {})
    manifest_key = rw_details.get("Key")
    results_prefix = f"runs/{run_id}/map-results/"

    if not manifest_key:
        all_keys = _list_s3_keys(s3, bucket, results_prefix)
        manifest_candidates = sorted(k for k in all_keys if k.endswith("/manifest.json"))
        manifest_key = manifest_candidates[-1] if manifest_candidates else None

    succeeded_keys: list[str] = []
    failed_keys: list[str] = []
    if manifest_key:
        rw_manifest = _read_s3_json(s3, bucket, str(manifest_key))
        result_files = rw_manifest.get("ResultFiles", {})
        succeeded_keys = [str(f["Key"]) for f in result_files.get("SUCCEEDED", [])]
        failed_keys = [str(f["Key"]) for f in result_files.get("FAILED", [])]
    else:
        all_keys = _list_s3_keys(s3, bucket, results_prefix)
        succeeded_keys = sorted(k for k in all_keys if "/SUCCEEDED_" in k and k.endswith(".json"))
        failed_keys = sorted(k for k in all_keys if "/FAILED_" in k and k.endswith(".json"))

    worker_outputs: list[dict[str, Any]] = []
    for key in succeeded_keys:
        entries = _read_s3_json(s3, bucket, key)
        if isinstance(entries, list):
            for entry in entries:
                worker_outputs.append(_parse_worker_item(entry))

    failed_count = 0
    for key in failed_keys:
        entries = _read_s3_json(s3, bucket, key)
        if isinstance(entries, list):
            failed_count += len(entries)

    return worker_outputs, failed_count


def _parse_mask_key(key: str) -> tuple[int, str, str]:
    stem = PurePosixPath(key).stem
    parts = stem.split("_", 2)
    if len(parts) != 3:
        raise ValueError(f"Unexpected mask key filename format: {key}")
    return int(parts[0]), parts[1], parts[2]


def _pick_clearest_scene(
    worker_outputs: Iterable[dict[str, Any]],
    season: str,
) -> dict[str, Any] | None:
    candidates = [
        w
        for w in worker_outputs
        if w.get("status") == "PROCESSED"
        and w.get("season") == season
        and w.get("visual_href")
    ]
    if not candidates:
        return None
    best = max(
        candidates,
        key=lambda w: (float(w.get("clear_fraction", 0.0)), str(w.get("scene_id", ""))),
    )
    return {
        "scene_id": str(best["scene_id"]),
        "year": int(best["year"]),
        "season": str(best["season"]),
        "clear_fraction": float(best["clear_fraction"]),
        "visual_href": str(best["visual_href"]),
    }


def _iter_s3_masks(
    s3: Any,
    bucket: str,
    run_id: str,
) -> Iterable[tuple[int, str, np.ndarray, np.ndarray]]:
    mask_prefix = f"runs/{run_id}/masks/"
    mask_keys = sorted(k for k in _list_s3_keys(s3, bucket, mask_prefix) if k.endswith(".npz"))
    for key in mask_keys:
        year, season, _ = _parse_mask_key(key)
        raw_bytes = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
        with np.load(io.BytesIO(raw_bytes)) as npz:
            yield year, season, npz["water"], npz["valid"]


def _verify_s3_objects_exist(s3: Any, bucket: str, keys: Iterable[str]) -> None:
    for key in keys:
        s3.head_object(Bucket=bucket, Key=key)


def _passes_publish_quality_gate(
    processed: int,
    failed: int,
    planned: int,
) -> tuple[bool, float]:
    """Verify minimum processed scenes and failure-ratio threshold before MVCC publish."""
    failed_ratio = failed / max(planned, 1)
    passed = (
        processed >= MIN_PROCESSED_SCENES
        and failed_ratio <= MAX_FAILED_SCENE_RATIO
    )
    return passed, failed_ratio


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """Monoid Reducer & MVCC Publisher Lambda."""
    run_id = str(event["run_id"]).strip()
    if not run_id:
        raise ValueError("Missing non-empty 'run_id' in reducer event")
    city = str(event.get("city") or "bengaluru").strip().lower()
    bucket = require_env("ATLAS_BUCKET")
    table_name = require_env("ATLAS_TABLE")
    s3 = get_s3_client()

    worker_outputs, failed_count = _load_map_results(s3, bucket, run_id, event)
    processed_count = sum(1 for w in worker_outputs if w.get("status") == "PROCESSED")
    skipped_cloudy_count = sum(1 for w in worker_outputs if w.get("status") == "SKIPPED_CLOUDY")
    planned_count = int(
        event.get("total_planned") or (processed_count + skipped_cloudy_count + failed_count)
    )
    bands_saved = sum(max(0, 4 - int(w.get("bands_opened", 4))) for w in worker_outputs)
    total_worker_ms = sum(float(w.get("elapsed_ms", 0.0)) for w in worker_outputs)
    mean_worker_ms = total_worker_ms / len(worker_outputs) if worker_outputs else 0.0
    archive_bytes_total = sum(int(w.get("archive_bytes", 0)) for w in worker_outputs)

    gate_ok, failed_ratio = _passes_publish_quality_gate(
        processed_count, failed_count, planned_count
    )
    if not gate_ok:
        failed_at = utc_now_iso()
        reason = (
            f"MVCC publish quality gate failed for {run_id}: "
            f"processed={processed_count} (min={MIN_PROCESSED_SCENES}), "
            f"failed={failed_count}/{max(planned_count, 1)} "
            f"(ratio={failed_ratio:.3f}, max={MAX_FAILED_SCENE_RATIO:.2f})"
        )
        table = get_dynamodb_resource().Table(table_name)
        table.put_item(
            Item=to_dynamodb_safe(
                {
                    "PK": f"RUN#{run_id}",
                    "SK": "META",
                    "run_id": run_id,
                    "city": city,
                    "status": "FAILED_QUALITY_GATE",
                    "completed_at": failed_at,
                    "planned": planned_count,
                    "processed": processed_count,
                    "skipped_cloudy": skipped_cloudy_count,
                    "failed": failed_count,
                    "failed_ratio": round(failed_ratio, 4),
                    "min_processed_scenes": MIN_PROCESSED_SCENES,
                    "max_failed_scene_ratio": MAX_FAILED_SCENE_RATIO,
                    "bands_saved_by_scl_pushdown": bands_saved,
                    "total_worker_seconds": round(total_worker_ms / 1000.0, 3),
                    "mean_worker_ms": round(mean_worker_ms, 2),
                    "archive_gb_scanned": round(archive_bytes_total / 1e9, 4),
                    "error": reason,
                }
            )
        )
        raise RuntimeError(reason)

    # 1. Monoid reduction across all persisted .npz masks.
    bands = reduce_mask_arrays(_iter_s3_masks(s3, bucket, run_id), BENGALURU_GRID)

    # 2. Write Master COG to temp file, sample calibration points from it, upload to S3.
    master_cog_key = f"runs/{run_id}/master_atlas.tif"
    with tempfile.TemporaryDirectory() as tmpdir:
        cog_path = Path(tmpdir) / "master_atlas.tif"
        write_master_cog(cog_path, bands, BENGALURU_GRID)
        calibration_validation = sample_calibration_points_from_cog(cog_path, BENGALURU_GRID)
        s3.upload_file(
            str(cog_path),
            bucket,
            master_cog_key,
            ExtraArgs={"ContentType": "image/tiff"},
        )

    # 3. Render & warp all 5 MapLibre-aligned EPSG:3857 RGBA PNG overlays.
    dst_crs, dst_transform, dst_width, dst_height, overlay_corners = compute_web_mercator_grid(
        BENGALURU_GRID
    )
    thematic_utm = render_overlay_rgba_utm(bands)
    clearest_dry = _pick_clearest_scene(worker_outputs, "dry")
    clearest_monsoon = _pick_clearest_scene(worker_outputs, "monsoon")

    overlay_rgba_3857: dict[str, np.ndarray] = {
        name: warp_rgba_to_3857(
            rgba_utm,
            BENGALURU_GRID,
            dst_crs,
            dst_transform,
            dst_width,
            dst_height,
            rgb_resampling=Resampling.nearest,
        )
        for name, rgba_utm in thematic_utm.items()
    }
    overlay_rgba_3857["rgb_dry_best"] = render_visual_rgb_3857(
        clearest_dry["visual_href"] if clearest_dry else None,
        BENGALURU_GRID,
        dst_crs,
        dst_transform,
        dst_width,
        dst_height,
    )
    overlay_rgba_3857["rgb_monsoon_best"] = render_visual_rgb_3857(
        clearest_monsoon["visual_href"] if clearest_monsoon else None,
        BENGALURU_GRID,
        dst_crs,
        dst_transform,
        dst_width,
        dst_height,
    )

    overlay_keys: dict[str, str] = {}
    for name in OVERLAY_NAMES:
        key = f"runs/{run_id}/overlays/{name}.png"
        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=_encode_png(overlay_rgba_3857[name]),
            ContentType="image/png",
            CacheControl="public, max-age=31536000, immutable",
        )
        overlay_keys[name] = key

    # 4. Extract Top 15 hotspots & write hotspots.json + summary.json.
    hotspots = extract_hotspots(bands, BENGALURU_GRID)
    hotspots_key = f"runs/{run_id}/hotspots.json"
    s3.put_object(
        Bucket=bucket,
        Key=hotspots_key,
        Body=json.dumps(hotspots, indent=2).encode("utf-8"),
        ContentType="application/json",
    )

    completed_at = utc_now_iso()
    summary: dict[str, Any] = {
        "run_id": run_id,
        "city": city,
        "generated_at": completed_at,
        "planned": planned_count,
        "processed": processed_count,
        "skipped_cloudy": skipped_cloudy_count,
        "failed": failed_count,
        "bands_saved_by_scl_pushdown": bands_saved,
        "total_worker_seconds": round(total_worker_ms / 1000.0, 3),
        "mean_worker_ms": round(mean_worker_ms, 2),
        "archive_gb_scanned": round(archive_bytes_total / 1e9, 4),
        "clearest_dry_scene": clearest_dry,
        "clearest_monsoon_scene": clearest_monsoon,
        "master_cog_key": master_cog_key,
        "overlay_keys": overlay_keys,
        "overlay_corners": overlay_corners,
        "hotspots_key": hotspots_key,
        "hotspots_count": len(hotspots),
        "calibration_validation": calibration_validation,
    }
    summary_key = f"runs/{run_id}/summary.json"
    s3.put_object(
        Bucket=bucket,
        Key=summary_key,
        Body=json.dumps(summary, indent=2).encode("utf-8"),
        ContentType="application/json",
    )

    # 5. Atomic MVCC Snapshot Swap (verify Master COG + all 5 PNGs exist in S3 first).
    _verify_s3_objects_exist(s3, bucket, [master_cog_key, *overlay_keys.values()])

    table = get_dynamodb_resource().Table(table_name)
    table.put_item(
        Item=to_dynamodb_safe(
            {
                "PK": f"RUN#{run_id}",
                "SK": "META",
                "run_id": run_id,
                "city": city,
                "status": "COMPLETED",
                "completed_at": completed_at,
                "master_cog_key": master_cog_key,
                "summary_key": summary_key,
                **summary,
            }
        )
    )
    table.put_item(
        Item=to_dynamodb_safe(
            {
                "PK": f"CITY#{city}",
                "SK": "HOTSPOTS",
                "run_id": run_id,
                "updated_at": completed_at,
                "count": len(hotspots),
                "hotspots": hotspots,
            }
        )
    )
    table.put_item(
        Item=to_dynamodb_safe(
            {
                "PK": f"CITY#{city}",
                "SK": "ACTIVE",
                "active_run_id": run_id,
                "s3_prefix": f"runs/{run_id}",
                "overlay_corners": overlay_corners,
                "updated_at": completed_at,
                "summary": summary,
            }
        )
    )

    return {
        "run_id": run_id,
        "city": city,
        "status": "COMPLETED",
        "master_cog_key": master_cog_key,
        "summary_key": summary_key,
        "hotspots_count": len(hotspots),
    }
