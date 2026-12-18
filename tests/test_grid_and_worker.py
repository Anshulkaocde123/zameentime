from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from pyproj import Geod
from pystac import Asset
from rasterio.crs import CRS
from rasterio.io import MemoryFile
from rasterio.transform import Affine, from_origin

from backend.core.config import CALIBRATION_POINTS, SEASON_WINDOWS
from backend.core.grid import BENGALURU_GRID, CanonicalGrid
from backend.core.physics import wilson_interval
from backend.core.stac import (
    DEFAULT_SEASON_CLOUD_CAPS,
    DEFAULT_SEASON_TOP_K_PER_MONTH,
    MAX_MANIFEST_RECORD_BYTES,
    build_manifest,
    deduplicate_same_date_items,
    extract_band_radiometry,
    fetch_bengaluru_scenes,
)
from backend.core.worker_logic import SceneOutcome, process_scene, reduce_outcomes

_GEOD = Geod(ellps="WGS84")


def _write_gtiff(
    path: Path,
    arr: np.ndarray,
    transform: Affine,
    crs: CRS,
    nodata: int = 0,
) -> str:
    with MemoryFile() as mf:
        with mf.open(
            driver="GTiff",
            height=arr.shape[0],
            width=arr.shape[1],
            count=1,
            dtype=str(arr.dtype),
            crs=crs,
            transform=transform,
            nodata=nodata,
        ) as dst:
            dst.write(arr, 1)
        path.write_bytes(mf.read())
    return str(path)


def test_canonical_grid_shape_immutability_and_calibration_roundtrip() -> None:
    assert BENGALURU_GRID.crs == CRS.from_epsg(32643)
    assert BENGALURU_GRID.resolution == 20.0
    assert BENGALURU_GRID.shape == (BENGALURU_GRID.height, BENGALURU_GRID.width)
    assert BENGALURU_GRID.height > 900
    assert BENGALURU_GRID.width > 1000

    with pytest.raises(AttributeError):
        BENGALURU_GRID.width = 123  # type: ignore[misc]

    for name, (lat, lon) in CALIBRATION_POINTS.items():
        row, col = BENGALURU_GRID.latlon_to_rowcol(lat, lon)
        assert BENGALURU_GRID.contains_rowcol(row, col), f"{name} outside grid"
        rt_lat, rt_lon = BENGALURU_GRID.rowcol_to_latlon(row, col)
        _, _, distance_m = _GEOD.inv(lon, lat, rt_lon, rt_lat)
        assert distance_m < 20.0, f"{name} roundtrip error {distance_m:.2f}m >= 20m"


def test_boundless_partial_overlap_and_10m_20m_alignment(tmp_path: Path) -> None:
    crs = CRS.from_epsg(32643)
    grid = CanonicalGrid(
        crs=crs,
        transform=from_origin(780000.0, 1440000.0, 20.0, 20.0),
        width=16,
        height=16,
        bounds_utm=(780000.0, 1440000.0 - 320.0, 780320.0, 1440000.0),
        resolution=20.0,
    )

    # Partial scene covering only the left 10x16 columns (200m x 320m) of the 16x16 grid.
    scl_arr = np.full((16, 10), 6, dtype=np.uint8)
    swir_arr = np.full((16, 10), 1100, dtype=np.uint16)  # 0.01 reflectance
    green_arr = np.full((32, 20), 1800, dtype=np.uint16)  # 0.08 reflectance (10m)
    nir_arr = np.full((32, 20), 1200, dtype=np.uint16)  # 0.02 reflectance (10m)

    t20 = from_origin(780000.0, 1440000.0, 20.0, 20.0)
    t10 = from_origin(780000.0, 1440000.0, 10.0, 10.0)

    scene: dict[str, Any] = {
        "id": "S2_TEST_PARTIAL",
        "year": 2023,
        "season": "dry",
        "datetime": "2023-03-04T05:25:16+00:00",
        "cloud_cover": 0.0,
        "assets": {
            "scl": _write_gtiff(tmp_path / "scl.tif", scl_arr, t20, crs, nodata=0),
            "swir16": _write_gtiff(tmp_path / "swir.tif", swir_arr, t20, crs, nodata=0),
            "green": _write_gtiff(tmp_path / "green.tif", green_arr, t10, crs, nodata=0),
            "nir": _write_gtiff(tmp_path / "nir.tif", nir_arr, t10, crs, nodata=0),
        },
        "radiometry": {
            "scl": {"nodata": 0},
            "green": {"scale": 0.0001, "offset": -0.1, "nodata": 0},
            "nir": {"scale": 0.0001, "offset": -0.1, "nodata": 0},
            "swir16": {"scale": 0.0001, "offset": -0.1, "nodata": 0},
        },
    }

    outcome = process_scene(scene, grid, min_clear_fraction=0.15)
    assert outcome.status == "PROCESSED"
    assert outcome.scene_key == "2023/dry/S2_TEST_PARTIAL"
    assert outcome.water is not None and outcome.valid is not None
    assert outcome.water.shape == grid.shape
    assert outcome.valid.shape == grid.shape
    assert outcome.water.dtype == np.uint8
    assert outcome.valid.dtype == np.uint8

    # Left 10 columns are clear water; right 6 columns are boundless fill_value=0 -> invalid.
    assert outcome.valid[:, :10].all()
    assert not outcome.valid[:, 10:].any()
    assert outcome.water[:, :10].all()
    assert not outcome.water[:, 10:].any()


def test_scl_short_circuit_never_opens_spectral_bands(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crs = CRS.from_epsg(32643)
    grid = CanonicalGrid(
        crs=crs,
        transform=from_origin(780000.0, 1440000.0, 20.0, 20.0),
        width=10,
        height=10,
        bounds_utm=(780000.0, 1439800.0, 780200.0, 1440000.0),
        resolution=20.0,
    )

    scl_arr = np.full((10, 10), 9, dtype=np.uint8)  # 100% cloud -> clear_fraction = 0.0
    scl_arr[0, :] = 4  # 10% clear < 15% threshold
    scl_path = _write_gtiff(
        tmp_path / "scl_cloudy.tif",
        scl_arr,
        from_origin(780000.0, 1440000.0, 20.0, 20.0),
        crs,
        nodata=0,
    )

    opened_hrefs: list[str] = []
    real_open = __import__("rasterio").open

    def spy_open(href: str, *args: Any, **kwargs: Any) -> Any:
        opened_hrefs.append(href)
        if href != scl_path:
            raise AssertionError(f"Spectral band {href} should never be opened!")
        return real_open(href, *args, **kwargs)

    monkeypatch.setattr("backend.core.worker_logic.rasterio.open", spy_open)

    scene = {
        "id": "S2_CLOUDY",
        "year": 2023,
        "season": "monsoon",
        "datetime": "2023-07-01T05:25:00+00:00",
        "cloud_cover": 90.0,
        "assets": {
            "scl": scl_path,
            "green": "https://example.invalid/B03.tif",
            "nir": "https://example.invalid/B08.tif",
            "swir16": "https://example.invalid/B11.tif",
        },
    }

    outcome = process_scene(scene, grid, min_clear_fraction=0.15)
    assert outcome.status == "SKIPPED_CLOUDY"
    assert outcome.bands_opened == ("scl",)
    assert opened_hrefs == [scl_path]
    assert outcome.water is None
    assert outcome.valid is None
    assert outcome.clear_fraction == pytest.approx(0.10)


def test_monoid_reduction_order_and_partition_invariance() -> None:
    grid = CanonicalGrid(
        crs=CRS.from_epsg(32643),
        transform=from_origin(780000.0, 1440000.0, 20.0, 20.0),
        width=8,
        height=8,
        bounds_utm=(780000.0, 1439840.0, 780160.0, 1440000.0),
        resolution=20.0,
    )

    def _outcome(idx: int, water: np.ndarray | None, valid: np.ndarray | None) -> SceneOutcome:
        status = "PROCESSED" if water is not None and valid is not None else "SKIPPED_CLOUDY"
        return SceneOutcome(
            scene_id=f"S{idx}",
            scene_key=f"2023/monsoon/S{idx}",
            year=2023,
            season="monsoon",
            datetime=f"2023-08-0{idx}T05:25:00+00:00",
            cloud_cover=10.0,
            status=status,
            clear_fraction=1.0,
            valid_count=int(valid.sum()) if valid is not None else 0,
            water_count=int(water.sum()) if water is not None else 0,
            wilson_95=(0.0, 0.0, 0.0),
            read_seconds=0.01,
            bands_opened=(
                ("scl",) if status == "SKIPPED_CLOUDY" else ("scl", "swir16", "green", "nir")
            ),
            water=water,
            valid=valid,
        )

    v1 = np.ones((8, 8), dtype=np.uint8)
    w1 = np.zeros((8, 8), dtype=np.uint8)
    w1[:4, :4] = 1

    v2 = np.ones((8, 8), dtype=np.uint8)
    v2[0:2, :] = 0
    w2 = np.zeros((8, 8), dtype=np.uint8)
    w2[2:6, :4] = 1

    v3 = np.ones((8, 8), dtype=np.uint8)
    w3 = np.zeros((8, 8), dtype=np.uint8)
    w3[4:8, 4:8] = 1

    outcomes = [
        _outcome(1, w1, v1),
        _outcome(2, None, None),
        _outcome(3, w2, v2),
        _outcome(4, w3, v3),
    ]

    w_all, v_all = reduce_outcomes(outcomes, grid)
    w_rev, v_rev = reduce_outcomes(list(reversed(outcomes)), grid)

    w_part_a, v_part_a = reduce_outcomes([outcomes[0], outcomes[3]], grid)
    w_part_b, v_part_b = reduce_outcomes([outcomes[1], outcomes[2]], grid)

    assert np.array_equal(w_all, w_rev)
    assert np.array_equal(v_all, v_rev)
    assert np.array_equal(w_all, w_part_a + w_part_b)
    assert np.array_equal(v_all, v_part_a + v_part_b)

    assert wilson_interval(int(w_all.sum()), int(v_all.sum())) == wilson_interval(
        int((w_part_a + w_part_b).sum()), int((v_part_a + v_part_b).sum())
    )


def test_stac_radiometry_respects_boa_offset_applied() -> None:
    asset = Asset(
        href="https://example.com/B03.tif",
        extra_fields={"raster:bands": [{"nodata": 0, "scale": 0.0001, "offset": -0.1}]},
    )

    assert extract_band_radiometry(asset, boa_offset_applied=None) == {
        "scale": 0.0001,
        "offset": -0.1,
        "nodata": 0,
    }
    assert extract_band_radiometry(asset, boa_offset_applied=False) == {
        "scale": 0.0001,
        "offset": -0.1,
        "nodata": 0,
    }
    # When Earth Search has already applied the BOA offset, offset must resolve to 0.0.
    assert extract_band_radiometry(asset, boa_offset_applied=True) == {
        "scale": 0.0001,
        "offset": 0.0,
        "nodata": 0,
    }


def test_stac_same_date_dedup_and_manifest_size() -> None:
    scenes = [
        {
            "id": "S2A_T43PHQ_20230413",
            "date": "2023-04-13",
            "datetime": "2023-04-13T05:24:06+00:00",
            "year": 2023,
            "month": 4,
            "season": "dry",
            "cloud_cover": 0.0,
            "overlap_fraction": 0.097,
            "processing_baseline": 5.09,
            "nodata_pct": 1.0,
            "assets": {
                "scl": "https://example.com/phq/SCL.tif",
                "green": "https://example.com/phq/B03.tif",
                "nir": "https://example.com/phq/B08.tif",
                "swir16": "https://example.com/phq/B11.tif",
                "visual": "https://example.com/phq/TCI.tif",
            },
        },
        {
            "id": "S2A_T43PGQ_20230413_OLD",
            "date": "2023-04-13",
            "datetime": "2023-04-13T05:24:06+00:00",
            "year": 2023,
            "month": 4,
            "season": "dry",
            "cloud_cover": 0.1,
            "overlap_fraction": 1.0,
            "processing_baseline": 5.09,
            "nodata_pct": 0.85,
            "assets": {
                "scl": "https://example.com/pgq_old/SCL.tif",
                "green": "https://example.com/pgq_old/B03.tif",
                "nir": "https://example.com/pgq_old/B08.tif",
                "swir16": "https://example.com/pgq_old/B11.tif",
                "visual": "https://example.com/pgq_old/TCI.tif",
            },
        },
        {
            "id": "S2A_T43PGQ_20230413_NEW",
            "date": "2023-04-13",
            "datetime": "2023-04-13T05:24:06+00:00",
            "year": 2023,
            "month": 4,
            "season": "dry",
            "cloud_cover": 0.2,
            "overlap_fraction": 1.0,
            "processing_baseline": 5.11,
            "nodata_pct": 0.85,
            "assets": {
                "scl": "https://example.com/pgq_new/SCL.tif",
                "green": "https://example.com/pgq_new/B03.tif",
                "nir": "https://example.com/pgq_new/B08.tif",
                "swir16": "https://example.com/pgq_new/B11.tif",
                "visual": "https://example.com/pgq_new/TCI.tif",
            },
        },
    ]

    deduped = deduplicate_same_date_items(scenes)
    assert len(deduped) == 1
    assert deduped[0]["id"] == "S2A_T43PGQ_20230413_NEW"

    manifest = build_manifest(scenes=deduped)
    assert len(manifest) == 1
    assert manifest[0]["scene_key"] == "2023/dry/S2A_T43PGQ_20230413_NEW"
    payload_bytes = len(json.dumps(manifest[0], separators=(",", ":")).encode("utf-8"))
    assert payload_bytes < MAX_MANIFEST_RECORD_BYTES


def test_season_windows_and_stac_season_policies() -> None:
    assert "ulsoor_lake" in CALIBRATION_POINTS
    assert SEASON_WINDOWS["dry"].date_range(2022) == (
        "2022-02-15T00:00:00Z",
        "2022-04-15T23:59:59Z",
    )
    assert SEASON_WINDOWS["monsoon"].date_range(2022) == (
        "2022-06-01T00:00:00Z",
        "2022-11-15T23:59:59Z",
    )
    assert DEFAULT_SEASON_CLOUD_CAPS == {"dry": 35.0, "monsoon": 85.0}
    assert DEFAULT_SEASON_TOP_K_PER_MONTH == {"dry": 2, "monsoon": 4}

    class _FakePage:
        def __init__(self, items: list[Any]) -> None:
            self.items = items

    class _FakeSearch:
        def __init__(self, items: list[Any]) -> None:
            self._items = items

        def pages(self) -> list[_FakePage]:
            return [_FakePage(self._items)]

    class _FakeClient:
        def __init__(self) -> None:
            self.queries: list[dict[str, Any]] = []

        def search(self, **kwargs: Any) -> _FakeSearch:
            self.queries.append(kwargs)
            return _FakeSearch([])

    fake_client = _FakeClient()
    fetch_bengaluru_scenes(years=(2022,), client=fake_client)  # type: ignore[arg-type]
    assert len(fake_client.queries) == 2
    assert fake_client.queries[0]["query"] == {"eo:cloud_cover": {"lt": 35.0}}
    assert fake_client.queries[1]["query"] == {"eo:cloud_cover": {"lt": 85.0}}
