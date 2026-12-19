from __future__ import annotations

import time
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
import rasterio
from rasterio.enums import Resampling

from backend.core.config import S2_NODATA, S2_OFFSET, S2_SCALE
from backend.core.grid import CanonicalGrid
from backend.core.physics import (
    build_valid_mask,
    compute_water_mask,
    scale_s2_band,
    wilson_interval,
)

GDAL_ENV: dict[str, str] = {
    "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
    "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES",
    "AWS_NO_SIGN_REQUEST": "YES",
}

SceneStatus = Literal["PROCESSED", "SKIPPED_CLOUDY"]


@dataclass(frozen=True, slots=True)
class SceneOutcome:
    """Deterministic per-scene worker output on the canonical Bengaluru grid."""

    scene_id: str
    scene_key: str
    year: int
    season: str
    datetime: str
    cloud_cover: float
    status: SceneStatus
    clear_fraction: float
    valid_count: int
    water_count: int
    wilson_95: tuple[float, float, float]
    read_seconds: float
    bands_opened: tuple[str, ...]
    water: np.ndarray | None = None
    valid: np.ndarray | None = None


def make_scene_key(year: int, season: str, scene_id: str) -> str:
    """Return deterministic idempotent S3 key prefix for a scene."""
    return f"{year}/{season}/{scene_id}"


def _read_band_on_grid(
    href: str,
    grid: CanonicalGrid,
    resampling: Resampling,
) -> np.ndarray:
    """Read a single band aligned exactly to ``grid`` using boundless windowed reads."""
    with rasterio.open(href) as src:
        if src.crs != grid.crs:
            raise ValueError(
                f"CRS mismatch for {href}: expected {grid.crs}, got {src.crs}"
            )
        win = grid.window_in_raster(src.transform)
        return src.read(
            1,
            window=win,
            out_shape=grid.shape,
            boundless=True,
            fill_value=0,
            resampling=resampling,
        )


def _band_radiometry(scene: dict[str, Any], band: str) -> tuple[float, float, int]:
    meta = scene.get("radiometry", {}).get(band, {})
    scale = float(meta.get("scale", S2_SCALE))
    offset = float(meta.get("offset", S2_OFFSET))
    nodata = int(meta.get("nodata", S2_NODATA))
    return scale, offset, nodata


def process_scene(
    scene: dict[str, Any],
    grid: CanonicalGrid,
    min_clear_fraction: float = 0.15,
) -> SceneOutcome:
    """Process a single Sentinel-2 scene on ``grid`` with SCL-first predicate pushdown.

    Reads ``scl`` first; if ``clear_fraction < min_clear_fraction``, short-circuits and
    returns ``status="SKIPPED_CLOUDY"`` without opening ``green``, ``nir``, or ``swir16``.
    """
    scene_id = str(scene["id"])
    year = int(scene["year"])
    season = str(scene["season"])
    scene_key = str(scene.get("scene_key") or make_scene_key(year, season, scene_id))
    dt_str = str(scene["datetime"])
    cloud_cover = float(scene.get("cloud_cover", 0.0))
    assets: dict[str, str] = scene["assets"]

    t0 = time.perf_counter()
    with rasterio.Env(**GDAL_ENV):
        scl_raw = _read_band_on_grid(assets["scl"], grid, Resampling.nearest)
        scl = scl_raw.astype(np.uint8, copy=False)
        scl_valid = build_valid_mask(scl)
        clear_fraction = float(scl_valid.mean()) if scl_valid.size else 0.0

        if clear_fraction < min_clear_fraction:
            elapsed = time.perf_counter() - t0
            return SceneOutcome(
                scene_id=scene_id,
                scene_key=scene_key,
                year=year,
                season=season,
                datetime=dt_str,
                cloud_cover=cloud_cover,
                status="SKIPPED_CLOUDY",
                clear_fraction=clear_fraction,
                valid_count=int(scl_valid.sum()),
                water_count=0,
                wilson_95=(0.0, 0.0, 0.0),
                read_seconds=elapsed,
                bands_opened=("scl",),
                water=None,
                valid=None,
            )

        swir_raw = _read_band_on_grid(assets["swir16"], grid, Resampling.nearest)
        green_raw = _read_band_on_grid(assets["green"], grid, Resampling.average)
        nir_raw = _read_band_on_grid(assets["nir"], grid, Resampling.average)

    elapsed = time.perf_counter() - t0

    green = scale_s2_band(green_raw, *_band_radiometry(scene, "green"))
    nir = scale_s2_band(nir_raw, *_band_radiometry(scene, "nir"))
    swir16 = scale_s2_band(swir_raw, *_band_radiometry(scene, "swir16"))

    valid_bool = build_valid_mask(scl, green=green, nir=nir, swir16=swir16)
    water_bool = compute_water_mask(green, nir, swir16, valid_bool)

    valid_u8 = valid_bool.astype(np.uint8)
    water_u8 = water_bool.astype(np.uint8)
    valid_count = int(valid_u8.sum())
    water_count = int(water_u8.sum())

    return SceneOutcome(
        scene_id=scene_id,
        scene_key=scene_key,
        year=year,
        season=season,
        datetime=dt_str,
        cloud_cover=cloud_cover,
        status="PROCESSED",
        clear_fraction=float(valid_u8.mean()) if valid_u8.size else 0.0,
        valid_count=valid_count,
        water_count=water_count,
        wilson_95=wilson_interval(water_count, valid_count),
        read_seconds=elapsed,
        bands_opened=("scl", "swir16", "green", "nir"),
        water=water_u8,
        valid=valid_u8,
    )


def reduce_outcomes(
    outcomes: Iterable[SceneOutcome],
    grid: CanonicalGrid,
) -> tuple[np.ndarray, np.ndarray]:
    """Reduce processed scene masks via commutative, associative pixelwise summation."""
    water_sum = np.zeros(grid.shape, dtype=np.uint32)
    valid_sum = np.zeros(grid.shape, dtype=np.uint32)

    for outcome in outcomes:
        if outcome.status != "PROCESSED" or outcome.water is None or outcome.valid is None:
            continue
        if outcome.water.shape != grid.shape or outcome.valid.shape != grid.shape:
            raise ValueError(
                f"Shape mismatch for {outcome.scene_key}: "
                f"water={outcome.water.shape}, valid={outcome.valid.shape}, expected={grid.shape}"
            )
        water_sum += outcome.water
        valid_sum += outcome.valid

    return water_sum, valid_sum
