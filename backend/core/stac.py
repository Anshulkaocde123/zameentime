from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from pystac import Asset, Item
from pystac_client import Client

from backend.core.config import (
    BENGALURU_BBOX,
    DEFAULT_YEARS,
    EARTH_SEARCH_STAC_URL,
    S2_NODATA,
    S2_OFFSET,
    S2_SCALE,
    SEASON_WINDOWS,
    SENTINEL2_COLLECTION,
    Season,
)

REQUIRED_ASSETS: tuple[str, ...] = ("scl", "green", "nir", "swir16", "visual")
SPECTRAL_BANDS: tuple[str, ...] = ("green", "nir", "swir16")
ARCHIVE_SIZE_BANDS: tuple[str, ...] = ("scl", "green", "nir", "swir16")
MAX_MANIFEST_RECORD_BYTES: int = 2048

DEFAULT_SEASON_CLOUD_CAPS: dict[Season, float] = {
    "dry": 35.0,
    "monsoon": 85.0,
}
DEFAULT_SEASON_TOP_K_PER_MONTH: dict[Season, int] = {
    "dry": 2,
    "monsoon": 4,
}


def _bbox_overlap_fraction(
    item_bbox: Sequence[float] | None,
    target_bbox: tuple[float, float, float, float],
) -> float:
    """Return fraction of ``target_bbox`` area covered by ``item_bbox`` in ``[0.0, 1.0]``."""
    if item_bbox is None or len(item_bbox) < 4:
        return 0.0

    ix_min_x = max(float(item_bbox[0]), target_bbox[0])
    ix_min_y = max(float(item_bbox[1]), target_bbox[1])
    ix_max_x = min(float(item_bbox[2]), target_bbox[2])
    ix_max_y = min(float(item_bbox[3]), target_bbox[3])

    if ix_max_x <= ix_min_x or ix_max_y <= ix_min_y:
        return 0.0

    target_area = (target_bbox[2] - target_bbox[0]) * (target_bbox[3] - target_bbox[1])
    if target_area <= 0.0:
        return 0.0
    ix_area = (ix_max_x - ix_min_x) * (ix_max_y - ix_min_y)
    return min(1.0, ix_area / target_area)


def _extract_asset_href(asset: Asset) -> str:
    """Prefer S3 URI from STAC alternate extension when available, else HTTPS href."""
    alternate = asset.extra_fields.get("alternate")
    if isinstance(alternate, dict):
        s3_info = alternate.get("s3")
        if isinstance(s3_info, dict):
            s3_href = s3_info.get("href")
            if isinstance(s3_href, str) and s3_href:
                return s3_href
    return asset.href


def extract_band_radiometry(
    asset: Asset,
    boa_offset_applied: bool | None = None,
    include_scale_offset: bool = True,
) -> dict[str, float | int]:
    """Extract ``nodata``, ``scale``, and ``offset`` dynamically from STAC ``raster:bands``.

    Respects ``earthsearch:boa_offset_applied``: if ``True``, Earth Search has already
    baked the BOA offset into the raster DNs, so ``offset`` resolves to ``0.0`` to
    prevent double-subtracting ``-0.1``.
    """
    raster_bands = asset.extra_fields.get("raster:bands")
    band_meta: dict[str, Any] = (
        raster_bands[0] if isinstance(raster_bands, list) and raster_bands else {}
    )
    nodata = int(band_meta.get("nodata", S2_NODATA))
    if not include_scale_offset:
        return {"nodata": nodata}

    scale = float(band_meta.get("scale", S2_SCALE))
    if boa_offset_applied is True:
        offset = 0.0
    else:
        offset = float(band_meta.get("offset", S2_OFFSET))

    return {"scale": scale, "offset": offset, "nodata": nodata}


def _parse_processing_baseline(raw: Any) -> float:
    if isinstance(raw, (int, float)):
        return float(raw)
    if isinstance(raw, str):
        try:
            return float(raw)
        except ValueError:
            return 0.0
    return 0.0


def _item_to_scene_dict(
    item: Item,
    season: Season,
    year: int,
    overlap_fraction: float,
) -> dict[str, Any] | None:
    """Convert a STAC Item to a compact typed scene dictionary, or None if incomplete."""
    if not all(name in item.assets for name in REQUIRED_ASSETS):
        return None

    dt = item.datetime
    if dt is None:
        raw_dt = item.properties.get("datetime")
        if not isinstance(raw_dt, str):
            return None
        dt = datetime.fromisoformat(raw_dt.replace("Z", "+00:00"))

    cloud_cover = float(item.properties.get("eo:cloud_cover", 100.0))
    boa_applied_raw = item.properties.get("earthsearch:boa_offset_applied")
    boa_offset_applied = boa_applied_raw if isinstance(boa_applied_raw, bool) else None

    assets = {name: _extract_asset_href(item.assets[name]) for name in REQUIRED_ASSETS}
    file_sizes: dict[str, int] = {}
    for band in ARCHIVE_SIZE_BANDS:
        raw_size = item.assets[band].extra_fields.get("file:size")
        if isinstance(raw_size, (int, float)) and not isinstance(raw_size, bool) and raw_size >= 0:
            file_sizes[band] = int(raw_size)

    radiometry: dict[str, dict[str, float | int]] = {
        "scl": extract_band_radiometry(
            item.assets["scl"],
            boa_offset_applied=boa_offset_applied,
            include_scale_offset=False,
        )
    }
    for band in SPECTRAL_BANDS:
        radiometry[band] = extract_band_radiometry(
            item.assets[band],
            boa_offset_applied=boa_offset_applied,
            include_scale_offset=True,
        )

    scene_dict: dict[str, Any] = {
        "scene_key": f"{year}/{season}/{item.id}",
        "id": item.id,
        "datetime": dt.isoformat(),
        "date": dt.date().isoformat(),
        "season": season,
        "year": year,
        "month": dt.month,
        "cloud_cover": round(cloud_cover, 4),
        "overlap_fraction": round(overlap_fraction, 4),
        "processing_baseline": _parse_processing_baseline(
            item.properties.get("s2:processing_baseline")
        ),
        "nodata_pct": round(float(item.properties.get("s2:nodata_pixel_percentage", 0.0)), 4),
        "assets": assets,
        "radiometry": radiometry,
    }
    if file_sizes:
        scene_dict["file_sizes"] = file_sizes
    return scene_dict


def deduplicate_same_date_items(scenes: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep the single best capture per acquisition date across MGRS tiles and baselines."""
    by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for scene in scenes:
        date_key = str(scene.get("date") or str(scene["datetime"])[:10])
        by_date[date_key].append(scene)

    best_per_date: list[dict[str, Any]] = []
    for date_key in sorted(by_date):
        winner = min(
            by_date[date_key],
            key=lambda s: (
                -round(float(s.get("overlap_fraction", 1.0)), 4),
                -_parse_processing_baseline(s.get("processing_baseline")),
                float(s.get("nodata_pct", 0.0)),
                float(s["cloud_cover"]),
                str(s["id"]),
            ),
        )
        best_per_date.append(winner)
    return best_per_date


def fetch_bengaluru_scenes(
    years: Sequence[int] = DEFAULT_YEARS,
    max_cloud_cover: float | None = None,
    bbox: tuple[float, float, float, float] = BENGALURU_BBOX,
    top_k_per_month: int | None = None,
    min_overlap_fraction: float = 0.15,
    season_cloud_caps: Mapping[Season, float] | None = None,
    season_top_k: Mapping[Season, int] | None = None,
    client: Client | None = None,
) -> list[dict[str, Any]]:
    """Query Earth Search v1 for Sentinel-2 C1 L2A scenes intersecting ``bbox``.

    Uses season-specific cloud caps and monthly quotas by default (``dry``:
    ``cloud < 35%``, top 2/month; ``monsoon``: ``cloud < 85%``, top 4/month),
    paginates all STAC pages, deduplicates same-date MGRS/baseline captures,
    and filters edge slivers below ``min_overlap_fraction``.
    """
    stac_client = client or Client.open(EARTH_SEARCH_STAC_URL)
    cloud_caps = season_cloud_caps or DEFAULT_SEASON_CLOUD_CAPS
    monthly_caps = season_top_k or DEFAULT_SEASON_TOP_K_PER_MONTH
    selected: list[dict[str, Any]] = []

    for year in years:
        for season, window in SEASON_WINDOWS.items():
            season_cloud_cap = (
                max_cloud_cover if max_cloud_cover is not None else cloud_caps[season]
            )
            season_top_k_cap = (
                top_k_per_month if top_k_per_month is not None else monthly_caps[season]
            )
            start, end = window.date_range(year)
            search = stac_client.search(
                collections=[SENTINEL2_COLLECTION],
                bbox=bbox,
                datetime=f"{start}/{end}",
                query={"eo:cloud_cover": {"lt": season_cloud_cap}},
                limit=100,
            )

            season_candidates: list[dict[str, Any]] = []
            for page in search.pages():
                for item in page.items:
                    overlap = _bbox_overlap_fraction(item.bbox, bbox)
                    if overlap < min_overlap_fraction:
                        continue
                    scene = _item_to_scene_dict(
                        item, season=season, year=year, overlap_fraction=overlap
                    )
                    if scene is not None:
                        season_candidates.append(scene)

            unique_date_scenes = deduplicate_same_date_items(season_candidates)
            by_month: dict[tuple[int, int], list[dict[str, Any]]] = defaultdict(list)
            for scene in unique_date_scenes:
                by_month[(year, int(scene["month"]))].append(scene)

            for key in sorted(by_month):
                monthly = sorted(
                    by_month[key],
                    key=lambda s: (float(s["cloud_cover"]), str(s["datetime"])),
                )
                selected.extend(monthly[:season_top_k_cap])

    selected.sort(key=lambda s: (int(s["year"]), str(s["season"]), str(s["datetime"])))
    return selected


def build_manifest(
    scenes: Sequence[dict[str, Any]] | None = None,
    years: Sequence[int] = DEFAULT_YEARS,
    max_cloud_cover: float | None = None,
) -> list[dict[str, Any]]:
    """Build compact, JSON-serializable manifest records (<2 KB each) for Batch 2 map jobs."""
    source_scenes = (
        list(scenes)
        if scenes is not None
        else fetch_bengaluru_scenes(years=years, max_cloud_cover=max_cloud_cover)
    )

    manifest: list[dict[str, Any]] = []
    for scene in source_scenes:
        record: dict[str, Any] = {
            "scene_key": str(
                scene.get("scene_key") or f"{scene['year']}/{scene['season']}/{scene['id']}"
            ),
            "id": str(scene["id"]),
            "datetime": str(scene["datetime"]),
            "year": int(scene["year"]),
            "month": int(scene["month"]),
            "season": str(scene["season"]),
            "cloud_cover": float(scene["cloud_cover"]),
            "overlap_fraction": float(scene.get("overlap_fraction", 1.0)),
            "assets": {
                k: str(scene["assets"][k])
                for k in ("scl", "green", "nir", "swir16", "visual")
                if k in scene["assets"]
            },
            "radiometry": scene.get(
                "radiometry",
                {
                    "scl": {"nodata": S2_NODATA},
                    "green": {"scale": S2_SCALE, "offset": S2_OFFSET, "nodata": S2_NODATA},
                    "nir": {"scale": S2_SCALE, "offset": S2_OFFSET, "nodata": S2_NODATA},
                    "swir16": {"scale": S2_SCALE, "offset": S2_OFFSET, "nodata": S2_NODATA},
                },
            ),
        }
        raw_sizes = scene.get("file_sizes") or scene.get("file:size")
        if isinstance(raw_sizes, Mapping):
            file_sizes = {
                str(k): int(v)
                for k, v in raw_sizes.items()
                if k in ARCHIVE_SIZE_BANDS
                and isinstance(v, (int, float))
                and not isinstance(v, bool)
                and v >= 0
            }
            if file_sizes:
                record["file_sizes"] = file_sizes
        encoded_size = len(json.dumps(record, separators=(",", ":")).encode("utf-8"))
        if encoded_size >= MAX_MANIFEST_RECORD_BYTES:
            raise ValueError(
                f"Manifest record for {record['id']} is {encoded_size} bytes "
                f"(limit < {MAX_MANIFEST_RECORD_BYTES} bytes)"
            )
        manifest.append(record)

    return manifest
