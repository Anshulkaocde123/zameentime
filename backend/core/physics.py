from __future__ import annotations

import math

import numpy as np
from scipy.ndimage import binary_dilation, label

from backend.core.config import S2_NODATA, S2_OFFSET, S2_SCALE

_EIGHT_CONNECTED = np.ones((3, 3), dtype=bool)
_ZERO_F32 = np.float32(0.0)
_ONE_F32 = np.float32(1.0)
_EPS_F32 = np.float32(1e-6)
_NDWI_MIN_F32 = np.float32(-0.1)


def scale_s2_band(
    raw: np.ndarray,
    scale: float = S2_SCALE,
    offset: float = S2_OFFSET,
    nodata: int = S2_NODATA,
) -> np.ndarray:
    """Scale raw Sentinel-2 L2A DN values to surface reflectance ``float32`` in ``[0.0, 1.0]``.

    Masks ``nodata`` pixels to ``np.nan`` BEFORE applying ``scale`` and ``offset``,
    uses ``float32`` arithmetic (never ``float64``), and clips valid reflectance to
    ``[0.0, 1.0]`` so small negative dark-object noise cannot corrupt band ratios.
    """
    raw_arr = np.asarray(raw)
    out = np.full(raw_arr.shape, np.nan, dtype=np.float32)
    valid = raw_arr != nodata
    if np.any(valid):
        scaled = (
            raw_arr[valid].astype(np.float32) * np.float32(scale) + np.float32(offset)
        )
        np.clip(scaled, _ZERO_F32, _ONE_F32, out=scaled)
        out[valid] = scaled
    return out


def build_valid_mask(
    scl: np.ndarray,
    green: np.ndarray | None = None,
    nir: np.ndarray | None = None,
    swir16: np.ndarray | None = None,
) -> np.ndarray:
    """Build a boolean clear-pixel mask from Sentinel-2 SCL and optional reflectance bands.

    Excludes ``0`` (nodata), ``1`` (saturated/defective), and ``8, 9, 10`` (clouds/cirrus).
    For ``3`` (cloud shadow), excludes ONLY pixels within a 2-pixel dilation of clouds
    (``8, 9, 10``) so isolated dark permanent water is not falsely masked as shadow.
    If ``green``, ``nir``, or ``swir16`` are supplied, pixels with ``NaN`` (or non-finite
    values) in ANY band are also excluded.
    """
    scl_arr = np.asarray(scl)
    clouds = np.isin(scl_arr, (8, 9, 10))
    if np.any(clouds):
        cloud_buffer = binary_dilation(clouds, structure=_EIGHT_CONNECTED, iterations=2)
    else:
        cloud_buffer = np.zeros(scl_arr.shape, dtype=bool)

    excluded = np.isin(scl_arr, (0, 1, 8, 9, 10)) | ((scl_arr == 3) & cloud_buffer)
    valid = ~excluded

    for band in (green, nir, swir16):
        if band is not None:
            valid &= np.isfinite(np.asarray(band, dtype=np.float32))

    return valid


def compute_water_mask(
    green: np.ndarray,
    nir: np.ndarray,
    swir16: np.ndarray,
    valid: np.ndarray,
    min_blob_pixels: int = 8,
) -> np.ndarray:
    """Detect surface water via MNDWI + NDWI consensus and O(N) 8-connected blob filtering."""
    green_arr = np.clip(np.asarray(green, dtype=np.float32), _ZERO_F32, _ONE_F32)
    nir_arr = np.clip(np.asarray(nir, dtype=np.float32), _ZERO_F32, _ONE_F32)
    swir_arr = np.clip(np.asarray(swir16, dtype=np.float32), _ZERO_F32, _ONE_F32)

    usable = np.asarray(valid, dtype=bool) & (
        np.isfinite(green_arr) & np.isfinite(nir_arr) & np.isfinite(swir_arr)
    )

    with np.errstate(divide="ignore", invalid="ignore"):
        mndwi = (green_arr - swir_arr) / (green_arr + swir_arr + _EPS_F32)
        ndwi = (green_arr - nir_arr) / (green_arr + nir_arr + _EPS_F32)

    candidate = usable & (mndwi > _ZERO_F32) & (ndwi > _NDWI_MIN_F32)
    if min_blob_pixels <= 1:
        return candidate

    labeled, num_features = label(candidate, structure=_EIGHT_CONNECTED)
    if num_features == 0:
        return np.zeros(candidate.shape, dtype=bool)

    counts = np.bincount(labeled.ravel())
    keep = counts >= min_blob_pixels
    keep[0] = False
    return keep[labeled]


def wilson_interval(
    water_count: int,
    valid_count: int,
    z: float = 1.96,
) -> tuple[float, float, float]:
    """Return ``(point_estimate, lower_bound, upper_bound)`` using Wilson 95% score interval."""
    w = int(water_count)
    n = int(valid_count)
    if n <= 0:
        return (0.0, 0.0, 0.0)
    if w < 0 or w > n:
        raise ValueError(f"water_count ({w}) must be between 0 and valid_count ({n})")

    p = w / n
    z2 = z * z
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    margin = (z / denom) * math.sqrt((p * (1.0 - p) + z2 / (4.0 * n)) / n)

    lower = 0.0 if w == 0 else max(0.0, min(1.0, center - margin))
    upper = 1.0 if w == n else max(0.0, min(1.0, center + margin))
    point = max(0.0, min(1.0, p))
    return (point, lower, upper)
