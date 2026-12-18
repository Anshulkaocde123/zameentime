from __future__ import annotations

import time

import numpy as np
import pytest

from backend.core.physics import (
    build_valid_mask,
    compute_water_mask,
    scale_s2_band,
    wilson_interval,
)


def test_scale_s2_band_masks_nodata_before_offset_and_clips() -> None:
    raw = np.array([[0, 1000, 2500], [500, 0, 12000]], dtype=np.uint16)
    scaled = scale_s2_band(raw)

    assert scaled.dtype == np.float32
    assert np.isnan(scaled[0, 0])
    assert np.isnan(scaled[1, 1])
    # Crucially, nodata 0 must NOT become the -0.1 offset or 0.0.
    assert not np.isclose(scaled[0, 0], -0.1, equal_nan=False)

    assert np.isclose(scaled[0, 1], 0.0, atol=1e-6)
    assert np.isclose(scaled[0, 2], 0.15, atol=1e-6)
    # DN=500 -> -0.05 before clipping, clipped to 0.0.
    assert np.isclose(scaled[1, 0], 0.0, atol=1e-6)
    # DN=12000 -> 1.1 before clipping, clipped to 1.0.
    assert np.isclose(scaled[1, 2], 1.0, atol=1e-6)


def test_build_valid_mask_excludes_clouds_adjacent_shadows_and_band_nans() -> None:
    scl = np.full((9, 9), 6, dtype=np.uint8)  # dark water baseline
    scl[0, 0] = 0  # nodata
    scl[0, 1] = 1  # saturated
    scl[4, 4] = 9  # high-probability cloud

    # Shadows within 2-pixel dilation (Chebyshev distance <= 2 from (4, 4))
    scl[4, 6] = 3  # 2 pixels east -> excluded
    scl[2, 2] = 3  # 2 pixels NW diagonal -> excluded

    # Isolated dark water misclassified as SCL=3 >= 3 pixels from any cloud
    scl[4, 7] = 3  # 3 pixels east -> kept
    scl[8, 8] = 3  # far corner -> kept

    # Other cloud classes
    scl[0, 8] = 8  # medium cloud -> excluded
    scl[8, 0] = 10  # thin cirrus -> excluded

    green = np.full((9, 9), 0.08, dtype=np.float32)
    nir = np.full((9, 9), 0.02, dtype=np.float32)
    swir16 = np.full((9, 9), 0.01, dtype=np.float32)
    green[5, 6] = np.nan
    nir[6, 5] = np.nan
    swir16[6, 6] = np.nan

    valid = build_valid_mask(scl, green=green, nir=nir, swir16=swir16)

    assert valid.dtype == bool
    assert not valid[0, 0]
    assert not valid[0, 1]
    assert not valid[4, 4]
    assert not valid[0, 8]
    assert not valid[8, 0]
    assert not valid[4, 6]
    assert not valid[2, 2]
    assert valid[4, 7]
    assert valid[8, 8]
    assert valid[5, 5]
    # Any band NaN invalidates the pixel in the valid mask.
    assert not valid[5, 6]
    assert not valid[6, 5]
    assert not valid[6, 6]


def test_compute_water_mask_requires_mndwi_and_ndwi_agreement() -> None:
    shape = (6, 6)
    valid = np.ones(shape, dtype=bool)

    green = np.full(shape, 0.05, dtype=np.float32)
    nir = np.full(shape, 0.25, dtype=np.float32)
    swir16 = np.full(shape, 0.25, dtype=np.float32)

    # True water block (3x3 = 9 pixels >= 8)
    green[0:3, 0:3] = 0.08
    nir[0:3, 0:3] = 0.02
    swir16[0:3, 0:3] = 0.01

    # Case A: MNDWI > 0 but NDWI <= -0.1 (should NOT be water)
    green[3:6, 0:3] = 0.08
    swir16[3:6, 0:3] = 0.02
    nir[3:6, 0:3] = 0.20

    # Case B: NDWI > -0.1 but MNDWI <= 0 (should NOT be water)
    green[0:3, 3:6] = 0.08
    nir[0:3, 3:6] = 0.05
    swir16[0:3, 3:6] = 0.12

    mask = compute_water_mask(green, nir, swir16, valid, min_blob_pixels=8)

    assert mask[0:3, 0:3].all()
    assert not mask[3:6, 0:3].any()
    assert not mask[0:3, 3:6].any()


def test_negative_reflectance_clamping_and_zero_denominator_safety() -> None:
    shape = (4, 4)
    valid = np.ones(shape, dtype=bool)

    # Without [0, 1] clamping, green=-0.02 and swir16=-0.01 would produce
    # mndwi = (-0.01) / (-0.03) = +0.333 > 0 and falsely flag dark noise as water.
    green = np.full(shape, -0.02, dtype=np.float32)
    swir16 = np.full(shape, -0.01, dtype=np.float32)
    nir = np.full(shape, -0.03, dtype=np.float32)

    mask_neg = compute_water_mask(green, nir, swir16, valid, min_blob_pixels=8)
    assert not mask_neg.any()

    # Exact zeros must not divide by zero or raise warnings.
    zeros = np.zeros(shape, dtype=np.float32)
    mask_zero = compute_water_mask(zeros, zeros, zeros, valid, min_blob_pixels=8)
    assert not mask_zero.any()


def test_compute_water_mask_respects_valid_and_nan() -> None:
    shape = (4, 4)
    green = np.full(shape, 0.08, dtype=np.float32)
    nir = np.full(shape, 0.02, dtype=np.float32)
    swir16 = np.full(shape, 0.01, dtype=np.float32)
    valid = np.ones(shape, dtype=bool)

    valid[0, 0] = False
    green[0, 1] = np.nan

    mask = compute_water_mask(green, nir, swir16, valid, min_blob_pixels=8)
    assert not mask[0, 0]
    assert not mask[0, 1]
    assert mask[1:, :].all()


def test_compute_water_mask_8_pixel_blob_removal() -> None:
    shape = (10, 12)
    valid = np.ones(shape, dtype=bool)
    green = np.full(shape, 0.05, dtype=np.float32)
    nir = np.full(shape, 0.25, dtype=np.float32)
    swir16 = np.full(shape, 0.25, dtype=np.float32)

    seven_coords = [(1, 1), (1, 2), (1, 3), (2, 1), (2, 2), (2, 3), (3, 1)]
    for r, c in seven_coords:
        green[r, c] = 0.09
        nir[r, c] = 0.02
        swir16[r, c] = 0.01

    eight_coords = [
        (5, 6), (5, 7), (6, 6), (6, 7),
        (7, 8), (7, 9), (8, 8), (8, 9),
    ]
    for r, c in eight_coords:
        green[r, c] = 0.09
        nir[r, c] = 0.02
        swir16[r, c] = 0.01

    mask = compute_water_mask(green, nir, swir16, valid, min_blob_pixels=8)

    for r, c in seven_coords:
        assert not mask[r, c]
    for r, c in eight_coords:
        assert mask[r, c]
    assert int(mask.sum()) == 8


def test_blob_filter_1000x1000_o_n_performance() -> None:
    shape = (1000, 1000)
    valid = np.ones(shape, dtype=bool)
    green = np.full(shape, 0.05, dtype=np.float32)
    nir = np.full(shape, 0.25, dtype=np.float32)
    swir16 = np.full(shape, 0.25, dtype=np.float32)

    # Plant 5,000 isolated 1-pixel specks (separated by >= 2px) and a 100x100 lake.
    green[10:900:8, 10:900:8] = 0.09
    nir[10:900:8, 10:900:8] = 0.02
    swir16[10:900:8, 10:900:8] = 0.01

    green[900:1000, 900:1000] = 0.09
    nir[900:1000, 900:1000] = 0.02
    swir16[900:1000, 900:1000] = 0.01

    t0 = time.perf_counter()
    mask = compute_water_mask(green, nir, swir16, valid, min_blob_pixels=8)
    elapsed = time.perf_counter() - t0

    assert int(mask.sum()) == 100 * 100
    assert mask[900:1000, 900:1000].all()
    assert not mask[10:900:8, 10:900:8].any()
    assert elapsed < 0.1, f"O(N) 1000x1000 blob filter took {elapsed:.3f}s (>= 0.1s)"


def test_wilson_interval_edge_cases() -> None:
    assert wilson_interval(0, 0) == (0.0, 0.0, 0.0)

    p0, l0, u0 = wilson_interval(0, 100)
    assert p0 == 0.0
    assert l0 == 0.0
    assert 0.0 < u0 < 0.05

    p1, l1, u1 = wilson_interval(100, 100)
    assert p1 == 1.0
    assert u1 == 1.0
    assert 0.95 < l1 < 1.0

    p_small, l_small, u_small = wilson_interval(10, 20)
    p_large, l_large, u_large = wilson_interval(1000, 2000)
    assert p_small == pytest.approx(0.5)
    assert p_large == pytest.approx(0.5)
    assert (u_large - l_large) < (u_small - l_small)
    assert 0.0 <= l_small <= p_small <= u_small <= 1.0
    assert 0.0 <= l_large <= p_large <= u_large <= 1.0

    with pytest.raises(ValueError):
        wilson_interval(-1, 10)
    with pytest.raises(ValueError):
        wilson_interval(11, 10)
