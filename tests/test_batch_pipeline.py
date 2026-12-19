from __future__ import annotations

import io
import json
import os
import re
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import rasterio
from PIL import Image
from pystac import Asset, Item
from rasterio.crs import CRS
from rasterio.enums import Compression
from rasterio.io import MemoryFile
from rasterio.transform import Affine, from_origin
from rasterio.windows import Window

from backend.core.config import CALIBRATION_POINTS
from backend.core.grid import BENGALURU_GRID, CanonicalGrid
from backend.core.stac import MAX_MANIFEST_RECORD_BYTES, _item_to_scene_dict, build_manifest
from backend.lambdas import planner, raster_worker, reducer


class _FakeS3Body:
    def __init__(self, data: bytes) -> None:
        self._data = data

    def read(self) -> bytes:
        return self._data


class _FakeS3Paginator:
    def __init__(self, client: _FakeS3Client) -> None:
        self._client = client

    def paginate(self, Bucket: str, Prefix: str = "") -> list[dict[str, Any]]:
        contents = [
            {"Key": key, "Size": len(body)}
            for (b, key), body in sorted(self._client.objects.items())
            if b == Bucket and key.startswith(Prefix)
        ]
        return [{"Contents": contents}] if contents else [{}]


class _FakeS3Client:
    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}
        self.metadata: dict[tuple[str, str], dict[str, Any]] = {}

    def put_object(self, Bucket: str, Key: str, Body: bytes | str, **kwargs: Any) -> dict[str, Any]:
        raw = Body.encode("utf-8") if isinstance(Body, str) else bytes(Body)
        self.objects[(Bucket, Key)] = raw
        self.metadata[(Bucket, Key)] = dict(kwargs)
        return {"ETag": '"fake"'}

    def upload_file(self, Filename: str, Bucket: str, Key: str, **kwargs: Any) -> None:
        self.objects[(Bucket, Key)] = Path(Filename).read_bytes()

    def get_object(self, Bucket: str, Key: str) -> dict[str, Any]:
        if (Bucket, Key) not in self.objects:
            raise KeyError(f"NoSuchKey: s3://{Bucket}/{Key}")
        return {"Body": _FakeS3Body(self.objects[(Bucket, Key)])}

    def head_object(self, Bucket: str, Key: str) -> dict[str, Any]:
        if (Bucket, Key) not in self.objects:
            raise FileNotFoundError(f"Missing S3 object s3://{Bucket}/{Key}")
        return {"ContentLength": len(self.objects[(Bucket, Key)])}

    def get_paginator(self, name: str) -> _FakeS3Paginator:
        assert name == "list_objects_v2"
        return _FakeS3Paginator(self)


class _FakeDynamoTable:
    def __init__(self) -> None:
        self.items: dict[tuple[str, str], dict[str, Any]] = {}
        self.put_history: list[tuple[str, str]] = []

    def put_item(self, Item: dict[str, Any]) -> dict[str, Any]:
        key = (str(Item["PK"]), str(Item["SK"]))
        self.items[key] = Item
        self.put_history.append(key)
        return {}


class _FakeDynamoResource:
    def __init__(self) -> None:
        self.tables: dict[str, _FakeDynamoTable] = {}

    def Table(self, name: str) -> _FakeDynamoTable:
        if name not in self.tables:
            self.tables[name] = _FakeDynamoTable()
        return self.tables[name]


def _write_gtiff(
    path: Path,
    arr: np.ndarray,
    transform: Affine,
    crs: CRS,
    nodata: int = 0,
) -> str:
    count = 1 if arr.ndim == 2 else arr.shape[0]
    height, width = (arr.shape[0], arr.shape[1]) if arr.ndim == 2 else (arr.shape[1], arr.shape[2])
    with MemoryFile() as mf:
        with mf.open(
            driver="GTiff",
            height=height,
            width=width,
            count=count,
            dtype=str(arr.dtype),
            crs=crs,
            transform=transform,
            nodata=nodata,
        ) as dst:
            if arr.ndim == 2:
                dst.write(arr, 1)
            else:
                dst.write(arr)
        path.write_bytes(mf.read())
    return str(path)


def test_stac_manifest_includes_file_sizes_under_2kb() -> None:
    from datetime import UTC, datetime

    item = Item(
        id="S2B_T43PGQ_20240309_L2A",
        geometry={
            "type": "Polygon",
            "coordinates": [[[77.5, 12.8], [77.8, 12.8], [77.8, 13.1], [77.5, 13.1], [77.5, 12.8]]],
        },
        bbox=[77.5, 12.8, 77.8, 13.1],
        datetime=datetime(2024, 3, 9, 5, 25, 0, tzinfo=UTC),
        properties={"eo:cloud_cover": 5.2, "earthsearch:boa_offset_applied": False},
    )
    for name, fname, sz in [
        ("scl", "SCL.tif", 1_771_239),
        ("green", "B03.tif", 172_554_898),
        ("nir", "B08.tif", 178_215_764),
        ("swir16", "B11.tif", 51_716_044),
        ("visual", "TCI.tif", 165_268_661),
    ]:
        item.add_asset(
            name,
            Asset(
                href=f"https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/s2/{fname}",
                extra_fields={"file:size": sz},
            ),
        )

    scene = _item_to_scene_dict(item, season="dry", year=2024, overlap_fraction=1.0)
    assert scene is not None
    assert scene["file_sizes"] == {
        "scl": 1_771_239,
        "green": 172_554_898,
        "nir": 178_215_764,
        "swir16": 51_716_044,
    }
    manifest = build_manifest(scenes=[scene])
    assert len(manifest) == 1
    assert manifest[0]["file_sizes"] == scene["file_sizes"]
    encoded_bytes = len(json.dumps(manifest[0], separators=(",", ":")).encode("utf-8"))
    assert encoded_bytes < MAX_MANIFEST_RECORD_BYTES


def test_reducer_monoid_aggregation_and_12_band_cog_readback(tmp_path: Path) -> None:
    shape = BENGALURU_GRID.shape
    ulsoor_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["ulsoor_lake"])
    indira_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["indiranagar_control"])
    ecospace_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["ecospace_orr"])

    def _mask(
        water_rcs: list[tuple[int, int]],
        invalid_rcs: tuple[tuple[int, int], ...] | list[tuple[int, int]] = (),
    ) -> tuple[np.ndarray, np.ndarray]:
        w = np.zeros(shape, dtype=np.uint8)
        v = np.ones(shape, dtype=np.uint8)
        for r, c in water_rcs:
            w[r, c] = 1
        for r, c in invalid_rcs:
            v[r, c] = 0
            w[r, c] = 0
        return w, v

    masks = [
        (2023, "monsoon", *_mask([ulsoor_rc, ecospace_rc])),
        (2024, "monsoon", *_mask([ulsoor_rc, ecospace_rc])),
        (2025, "monsoon", *_mask([ulsoor_rc], invalid_rcs=[ecospace_rc])),
        (2026, "monsoon", *_mask([ulsoor_rc, ecospace_rc])),
        (2023, "dry", *_mask([ulsoor_rc])),
        (2024, "dry", *_mask([ulsoor_rc])),
    ]

    bands_fwd = reducer.reduce_mask_arrays(masks, BENGALURU_GRID)
    bands_rev = reducer.reduce_mask_arrays(list(reversed(masks)), BENGALURU_GRID)
    for name in bands_fwd:
        assert np.array_equal(bands_fwd[name], bands_rev[name])

    cog_path = tmp_path / "master_atlas.tif"
    reducer.write_master_cog(cog_path, bands_fwd, BENGALURU_GRID)

    with rasterio.open(cog_path) as src:
        assert src.driver == "GTiff"
        assert src.profile["tiled"] is True
        assert src.block_shapes == [(256, 256)] * 12
        assert src.compression == Compression.deflate
        assert src.crs == BENGALURU_GRID.crs
        assert src.transform == BENGALURU_GRID.transform
        assert src.count == 12
        assert src.dtypes == ("uint16",) * 12
        assert src.descriptions == reducer.master_band_names()

        # Single-pixel read-back via Window at Ulsoor Lake, Ecospace, Indiranagar.
        u_vals = src.read(window=Window(ulsoor_rc[1], ulsoor_rc[0], 1, 1))[:, 0, 0]
        assert tuple(int(x) for x in u_vals) == (4, 4, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1)

        e_vals = src.read(window=Window(ecospace_rc[1], ecospace_rc[0], 1, 1))[:, 0, 0]
        assert tuple(int(x) for x in e_vals) == (3, 3, 0, 2, 1, 1, 1, 1, 0, 0, 1, 1)

        i_vals = src.read(window=Window(indira_rc[1], indira_rc[0], 1, 1))[:, 0, 0]
        assert tuple(int(x) for x in i_vals) == (0, 4, 0, 2, 0, 1, 0, 1, 0, 1, 0, 1)

    cal = reducer.sample_calibration_points_from_cog(cog_path, BENGALURU_GRID)
    assert set(cal.keys()) == set(CALIBRATION_POINTS.keys())
    assert cal["ulsoor_lake"]["monsoon_freq"] == pytest.approx(1.0)
    assert cal["ulsoor_lake"]["dry_freq"] == pytest.approx(1.0)
    assert cal["ecospace_orr"]["monsoon_freq"] == pytest.approx(1.0)
    assert cal["ecospace_orr"]["dry_freq"] == pytest.approx(0.0)
    assert cal["ecospace_orr"]["seasonal_delta"] == pytest.approx(1.0)
    assert cal["indiranagar_control"]["monsoon_freq"] == pytest.approx(0.0)


def test_epsg3857_overlay_warping_corners_and_visual_rgb(tmp_path: Path) -> None:
    grid = CanonicalGrid(
        crs=CRS.from_epsg(32643),
        transform=from_origin(780000.0, 1440000.0, 20.0, 20.0),
        width=64,
        height=64,
        bounds_utm=(780000.0, 1440000.0 - 1280.0, 781280.0, 1440000.0),
        resolution=20.0,
    )
    m_water = np.zeros(grid.shape, dtype=np.uint16)
    m_valid = np.full(grid.shape, 4, dtype=np.uint16)
    d_water = np.zeros(grid.shape, dtype=np.uint16)
    d_valid = np.full(grid.shape, 4, dtype=np.uint16)

    # Permanent water block (dry_freq = 1.0, monsoon_freq = 1.0 -> delta = 0)
    m_water[8:16, 8:16] = 4
    d_water[8:16, 8:16] = 4

    # Seasonal expansion block (monsoon_freq = 1.0, dry_freq = 0.0 -> delta = 1.0)
    m_water[24:32, 24:32] = 4

    # Insufficient data block (monsoon_valid < 2)
    m_valid[40:48, 40:48] = 1

    bands = {
        "monsoon_water": m_water,
        "monsoon_valid": m_valid,
        "dry_water": d_water,
        "dry_valid": d_valid,
    }
    utm_overlays = reducer.render_overlay_rgba_utm(bands)
    assert int(utm_overlays["seasonal_expansion"][8:16, 8:16, 3].sum()) == 0
    assert (utm_overlays["seasonal_expansion"][24:32, 24:32, 3] > 0).all()
    assert (utm_overlays["permanent_water"][8:16, 8:16, 2] == 171).all()
    assert int(utm_overlays["permanent_water"][24:32, 24:32, 3].sum()) == 0
    assert (utm_overlays["insufficient_data"][40:48, 40:48, 3] == 140).all()

    dst_crs, dst_transform, dst_w, dst_h, corners = reducer.compute_web_mercator_grid(grid)
    assert dst_crs == CRS.from_epsg(3857)
    assert set(corners.keys()) == {"top_left", "top_right", "bottom_right", "bottom_left"}
    assert corners["top_left"][1] == pytest.approx(corners["top_right"][1], abs=1e-6)
    assert corners["bottom_left"][1] == pytest.approx(corners["bottom_right"][1], abs=1e-6)
    assert corners["top_left"][0] == pytest.approx(corners["bottom_left"][0], abs=1e-6)
    assert corners["top_right"][0] == pytest.approx(corners["bottom_right"][0], abs=1e-6)

    warped = reducer.warp_rgba_to_3857(
        utm_overlays["seasonal_expansion"], grid, dst_crs, dst_transform, dst_w, dst_h
    )
    assert warped.shape == (dst_h, dst_w, 4)
    assert warped.dtype == np.uint8
    assert int(warped[..., 3].sum()) > 0
    assert int(warped[0, 0, 3]) == 0

    # Real Sentinel-2 visual RGB clip path under GDAL_ENV (without global AWS_NO_SIGN_REQUEST).
    rgb_src = np.full((3, 64, 64), 120, dtype=np.uint8)
    visual_tif = _write_gtiff(tmp_path / "visual.tif", rgb_src, grid.transform, grid.crs, nodata=0)
    assert "AWS_NO_SIGN_REQUEST" not in os.environ
    warped_rgb = reducer.render_visual_rgb_3857(
        visual_tif, grid, dst_crs, dst_transform, dst_w, dst_h
    )
    assert warped_rgb.shape == (dst_h, dst_w, 4)
    assert int(warped_rgb[..., 3].max()) == 255


def test_seasonal_expansion_denoises_single_pass_noise_and_ramps_alpha() -> None:
    shape = (1, 7)
    bands = {
        # Col 0: single-pass urban noise (delta=0.05, water=1, valid=20) -> alpha 0
        # Col 1: single-pass >= 0.12 (delta=0.20, water=1, valid=5) -> alpha 0 (water < 2)
        # Col 2: low delta multi-pass (delta=0.10, water=2, valid=20) -> alpha 0 (delta < 0.12)
        # Col 3: insufficient valid passes (water=1, valid=1) -> alpha 0
        # Col 4: lower ramp edge (delta=0.12, water=3, valid=25) -> translucent cyan, alpha 90
        # Col 5: genuine expansion (delta=0.25, water=7, valid=28) -> warm amber, alpha 185
        # Col 6: high expansion (delta=0.55, water=11, valid=20) -> crimson/coral, alpha 235..255
        "monsoon_water": np.array([[1, 1, 2, 1, 3, 7, 11]], dtype=np.uint16),
        "monsoon_valid": np.array([[20, 5, 20, 1, 25, 28, 20]], dtype=np.uint16),
        "dry_water": np.zeros(shape, dtype=np.uint16),
        "dry_valid": np.full(shape, 23, dtype=np.uint16),
    }

    rgba = reducer.render_overlay_rgba_utm(bands)["seasonal_expansion"][0]

    # Single-pass / sub-threshold noise is completely transparent.
    assert int(rgba[0, 3]) == 0
    assert int(rgba[1, 3]) == 0
    assert int(rgba[2, 3]) == 0
    assert int(rgba[3, 3]) == 0

    # 0.12..0.25 -> translucent cyan (alpha 90..185)
    assert int(rgba[4, 3]) == 90
    assert rgba[4, 2] > rgba[4, 0]

    # 0.25..0.45 -> warm amber (alpha 185..230); genuine expansion (delta=0.25, water=7) is visible.
    assert int(rgba[5, 3]) == 185
    assert rgba[5, 0] > rgba[5, 1] > rgba[5, 2]

    # >= 0.45 -> high-contrast crimson/coral (alpha 235..255)
    assert 235 <= int(rgba[6, 3]) <= 255
    assert rgba[6, 0] > rgba[6, 2] > rgba[6, 1]


def test_hotspot_extraction_filtering_and_top_15_ranking() -> None:
    grid = CanonicalGrid(
        crs=CRS.from_epsg(32643),
        transform=from_origin(780000.0, 1440000.0, 20.0, 20.0),
        width=200,
        height=200,
        bounds_utm=(780000.0, 1436000.0, 784000.0, 1440000.0),
        resolution=20.0,
    )
    m_water = np.zeros(grid.shape, dtype=np.uint16)
    m_valid = np.full(grid.shape, 6, dtype=np.uint16)
    d_water = np.zeros(grid.shape, dtype=np.uint16)
    d_valid = np.full(grid.shape, 4, dtype=np.uint16)

    # Tiny 12-pixel blob (< 20 pixels = 0.8 ha) -> must be excluded.
    m_water[2:5, 2:6] = 6

    # 17 qualifying blobs of distinct sizes (20 + idx pixels) separated by >= 2 rows/cols.
    for idx in range(17):
        r0 = 10 + idx * 10
        width_px = 20 + idx
        m_water[r0 : r0 + 2, 10 : 10 + width_px] = 5  # freq = 5/6 = 0.8333, delta >= 0.25

    bands = {
        "monsoon_water": m_water,
        "monsoon_valid": m_valid,
        "dry_water": d_water,
        "dry_valid": d_valid,
    }
    hotspots = reducer.extract_hotspots(bands, grid)
    assert len(hotspots) == 15
    assert hotspots[0]["id"] == "hotspot-01"
    # Largest blob has 2 * (20 + 16) = 72 pixels * 0.04 ha = 2.88 ha.
    assert hotspots[0]["area_hectares"] == pytest.approx(72 * 0.04)
    # Smallest of top-15 has 2 * (20 + 2) = 44 pixels * 0.04 ha = 1.76 ha.
    assert hotspots[-1]["area_hectares"] == pytest.approx(44 * 0.04)
    for hs in hotspots:
        assert hs["area_hectares"] >= 0.8
        assert hs["mean_seasonal_delta"] >= 0.25
        assert 0.0 <= hs["wilson_ci_low"] <= hs["wilson_ci_high"] <= 1.0
        assert hs["mean_valid_passes"] == pytest.approx(6.0)


def test_end_to_end_lambda_handlers_contract(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_s3 = _FakeS3Client()
    fake_ddb = _FakeDynamoResource()
    bucket = "test-atlas-bucket"
    table_name = "test-atlas-table"

    monkeypatch.setenv("ATLAS_BUCKET", bucket)
    monkeypatch.setenv("ATLAS_TABLE", table_name)
    monkeypatch.setenv("MAX_CONCURRENCY", "8")
    for mod in (planner, raster_worker, reducer):
        monkeypatch.setattr(mod, "get_s3_client", lambda: fake_s3)
    for mod in (planner, reducer):
        monkeypatch.setattr(mod, "get_dynamodb_resource", lambda: fake_ddb)

    # Create local GeoTIFFs aligned to BENGALURU_GRID for 3 synthetic scenes.
    crs = BENGALURU_GRID.crs
    t20 = BENGALURU_GRID.transform
    h, w = BENGALURU_GRID.shape
    t10 = Affine(10.0, 0.0, t20.c, 0.0, -10.0, t20.f)

    scl_clear = np.full((h, w), 6, dtype=np.uint8)
    green_clear = np.full((h * 2, w * 2), 1800, dtype=np.uint16)
    nir_clear = np.full((h * 2, w * 2), 1200, dtype=np.uint16)
    swir_clear = np.full((h, w), 1100, dtype=np.uint16)
    visual_clear = np.full((3, h, w), 100, dtype=np.uint8)

    scl_cloudy = np.full((h, w), 9, dtype=np.uint8)  # 100% cloud -> SKIPPED_CLOUDY

    scene_dry = {
        "scene_key": "2023/dry/S2A_DRY_CLEAR",
        "id": "S2A_DRY_CLEAR",
        "datetime": "2023-03-04T05:25:00+00:00",
        "year": 2023,
        "month": 3,
        "season": "dry",
        "cloud_cover": 2.0,
        "overlap_fraction": 1.0,
        "assets": {
            "scl": _write_gtiff(tmp_path / "dry_scl.tif", scl_clear, t20, crs),
            "green": _write_gtiff(tmp_path / "dry_green.tif", green_clear, t10, crs),
            "nir": _write_gtiff(tmp_path / "dry_nir.tif", nir_clear, t10, crs),
            "swir16": _write_gtiff(tmp_path / "dry_swir.tif", swir_clear, t20, crs),
            "visual": _write_gtiff(tmp_path / "dry_vis.tif", visual_clear, t20, crs),
        },
        "radiometry": {
            "scl": {"nodata": 0},
            "green": {"scale": 0.0001, "offset": -0.1, "nodata": 0},
            "nir": {"scale": 0.0001, "offset": -0.1, "nodata": 0},
            "swir16": {"scale": 0.0001, "offset": -0.1, "nodata": 0},
        },
        "file_sizes": {"scl": 1000, "green": 2000, "nir": 3000, "swir16": 4000},
    }
    scene_monsoon_cloudy = {
        "scene_key": "2023/monsoon/S2B_MONSOON_CLOUDY",
        "id": "S2B_MONSOON_CLOUDY",
        "datetime": "2023-07-10T05:25:00+00:00",
        "year": 2023,
        "month": 7,
        "season": "monsoon",
        "cloud_cover": 80.0,
        "overlap_fraction": 1.0,
        "assets": {
            "scl": _write_gtiff(tmp_path / "mon_scl.tif", scl_cloudy, t20, crs),
            "green": "https://example.invalid/unused_green.tif",
            "nir": "https://example.invalid/unused_nir.tif",
            "swir16": "https://example.invalid/unused_swir.tif",
            "visual": "https://example.invalid/unused_visual.tif",
        },
        "file_sizes": {"scl": 500, "green": 1500, "nir": 1500, "swir16": 1500},
    }
    scene_monsoon_clear = {
        **scene_dry,
        "scene_key": "2024/monsoon/S2A_MONSOON_CLEAR",
        "id": "S2A_MONSOON_CLEAR",
        "datetime": "2024-08-15T05:25:00+00:00",
        "year": 2024,
        "month": 8,
        "season": "monsoon",
    }

    fake_manifest = [scene_dry, scene_monsoon_cloudy, scene_monsoon_clear]
    captured_years: list[tuple[int, ...]] = []

    def _fake_build_manifest(*, years: tuple[int, ...] = ()) -> list[dict[str, Any]]:
        captured_years.append(tuple(years))
        return fake_manifest

    monkeypatch.setattr(planner, "build_manifest", _fake_build_manifest)

    # 1. Planner invocation (auto-generated run_id)
    plan_out = planner.handler({"city": "bengaluru"})
    assert captured_years == [(2023, 2024, 2025, 2026)]
    run_id = plan_out["run_id"]
    assert re.match(r"^bengaluru-\d{8}-\d{6}$", run_id)
    assert plan_out["manifest_bucket"] == bucket
    assert plan_out["manifest_key"] == f"runs/{run_id}/manifest.json"
    assert plan_out["total_planned"] == 3
    assert (bucket, plan_out["manifest_key"]) in fake_s3.objects
    assert fake_ddb.tables[table_name].items[(f"RUN#{run_id}", "META")]["status"] == "RUNNING"

    # 2. Worker invocations
    worker_results = [
        raster_worker.handler({"run_id": run_id, "scene": scene}) for scene in fake_manifest
    ]
    for res in worker_results:
        assert len(json.dumps(res).encode("utf-8")) < 1024

    assert worker_results[0]["status"] == "PROCESSED"
    assert worker_results[0]["bands_opened"] == 4
    assert worker_results[0]["archive_bytes"] == 10000
    assert worker_results[0]["mask_key"] == f"runs/{run_id}/masks/2023_dry_S2A_DRY_CLEAR.npz"

    assert worker_results[1]["status"] == "SKIPPED_CLOUDY"
    assert worker_results[1]["bands_opened"] == 1
    assert worker_results[1]["mask_key"] is None

    # 3. Write Step Functions ResultWriter structure to fake S3
    rw_prefix = f"runs/{run_id}/map-results/exec-1"
    succeeded_key = f"{rw_prefix}/SUCCEEDED_0.json"
    failed_key = f"{rw_prefix}/FAILED_0.json"
    rw_manifest_key = f"{rw_prefix}/manifest.json"
    fake_s3.put_object(
        bucket,
        succeeded_key,
        json.dumps([{"Output": json.dumps(r)} for r in worker_results]),
    )
    fake_s3.put_object(bucket, failed_key, json.dumps([]))
    fake_s3.put_object(
        bucket,
        rw_manifest_key,
        json.dumps(
            {
                "DestinationBucket": bucket,
                "ResultFiles": {
                    "SUCCEEDED": [{"Key": succeeded_key}],
                    "FAILED": [{"Key": failed_key}],
                },
            }
        ),
    )

    # 4. Reducer invocation (3-scene synthetic test overrides MIN_PROCESSED_SCENES=2)
    monkeypatch.setattr(reducer, "MIN_PROCESSED_SCENES", 2)
    red_out = reducer.handler(
        {
            **plan_out,
            "map_result": {
                "ResultWriterDetails": {"Bucket": bucket, "Key": rw_manifest_key},
            },
        }
    )
    assert red_out["status"] == "COMPLETED"
    assert (bucket, f"runs/{run_id}/master_atlas.tif") in fake_s3.objects
    for overlay in reducer.OVERLAY_NAMES:
        key = f"runs/{run_id}/overlays/{overlay}.png"
        png_bytes = fake_s3.objects[(bucket, key)]
        img = Image.open(io.BytesIO(png_bytes))
        assert img.mode == "RGBA"
        assert fake_s3.metadata[(bucket, key)]["ContentType"] == "image/png"
        assert (
            fake_s3.metadata[(bucket, key)]["CacheControl"]
            == "public, max-age=31536000, immutable"
        )

    summary = json.loads(fake_s3.objects[(bucket, f"runs/{run_id}/summary.json")].decode("utf-8"))
    assert summary["planned"] == 3
    assert summary["processed"] == 2
    assert summary["skipped_cloudy"] == 1
    assert summary["failed"] == 0
    assert summary["bands_saved_by_scl_pushdown"] == 3
    assert set(summary["calibration_validation"].keys()) == set(CALIBRATION_POINTS.keys())

    ddb_items = fake_ddb.tables[table_name].items
    assert ddb_items[(f"RUN#{run_id}", "META")]["status"] == "COMPLETED"
    assert ddb_items[("CITY#bengaluru", "ACTIVE")]["active_run_id"] == run_id
    assert ("CITY#bengaluru", "HOTSPOTS") in ddb_items
    # ACTIVE pointer must be written after RUN#META and CITY#HOTSPOTS.
    assert fake_ddb.tables[table_name].put_history[-1] == ("CITY#bengaluru", "ACTIVE")


def test_asl_state_machine_and_auth_guardrails() -> None:
    root = Path(__file__).resolve().parent.parent
    asl = json.loads((root / "statemachine" / "water_atlas.asl.json").read_text(encoding="utf-8"))

    assert asl["StartAt"] == "PlanManifest"
    states = asl["States"]
    assert set(states.keys()) == {"PlanManifest", "ProcessScenesMap", "ReduceAndPublish"}

    map_state = states["ProcessScenesMap"]
    assert map_state["Type"] == "Map"
    assert map_state["ToleratedFailurePercentage"] == 10
    assert map_state["ItemProcessor"]["ProcessorConfig"] == {
        "Mode": "DISTRIBUTED",
        "ExecutionType": "EXPRESS",
    }
    assert map_state["ItemReader"]["ReaderConfig"]["InputType"] == "JSON"
    assert "MaxConcurrencyPath" in map_state or "MaxConcurrency" in map_state
    worker_task = map_state["ItemProcessor"]["States"]["RunRasterWorker"]
    retry_errors = set(worker_task["Retry"][0]["ErrorEquals"])
    assert {
        "Lambda.TooManyRequestsException",
        "Lambda.ServiceException",
        "Lambda.AWSLambdaException",
        "Lambda.SdkClientException",
    }.issubset(retry_errors)

    # Guardrail: AWS_NO_SIGN_REQUEST must NEVER be set globally in Dockerfile or template.yaml.
    dockerfile_text = (root / "backend" / "Dockerfile").read_text(encoding="utf-8")
    assert "ENV AWS_NO_SIGN_REQUEST" not in dockerfile_text

    template_text = (root / "template.yaml").read_text(encoding="utf-8")
    assert "AWS_NO_SIGN_REQUEST" not in template_text
    assert "AWS::CloudFront::Distribution" not in template_text
    assert "CloudFrontDomain" not in template_text
    assert "BlockPublicAcls: true" in template_text
    assert "BlockPublicPolicy: true" in template_text
    assert "IgnorePublicAcls: true" in template_text
    assert "RestrictPublicBuckets: true" in template_text
    assert "CorsConfiguration:" in template_text
    assert "CorsRules:" in template_text
    assert "- GET" in template_text
    assert "- HEAD" in template_text
    assert "MaxAge: 3600" in template_text
    assert "zameentime-water-atlas-pipeline" in template_text
    for cmd in (
        "backend.lambdas.planner.handler",
        "backend.lambdas.raster_worker.handler",
        "backend.lambdas.reducer.handler",
    ):
        assert cmd in template_text
    for output_name in (
        "AtlasBucketName:",
        "AtlasTableName:",
        "StateMachineArn:",
        "PipelineFailureQueueUrl:",
    ):
        assert output_name in template_text


def test_sam_template_well_architected_ops_and_ci() -> None:
    root = Path(__file__).resolve().parent.parent
    template_text = (root / "template.yaml").read_text(encoding="utf-8")

    # EventBridge monthly schedule -> Step Functions with dedicated IAM role + SQS DLQ
    assert "PipelineFailureQueue:" in template_text
    assert "Type: AWS::SQS::Queue" in template_text
    assert "MessageRetentionPeriod: 1209600" in template_text
    assert "PipelineFailureQueuePolicy:" in template_text
    assert "events.amazonaws.com" in template_text
    assert "sqs:SendMessage" in template_text

    assert "MonthlyWinterRefreshRole:" in template_text
    assert "states:StartExecution" in template_text
    assert "MonthlyWinterRefreshRule:" in template_text
    assert "Type: AWS::Events::Rule" in template_text
    assert 'ScheduleExpression: "cron(0 2 1 * ? *)"' in template_text
    assert "State: ENABLED" in template_text
    assert '{"city":"bengaluru"}' in template_text
    assert "DeadLetterConfig:" in template_text

    # CloudWatch operational alarms + SNS topic
    assert "OpsAlertsTopic:" in template_text
    assert "Type: AWS::SNS::Topic" in template_text
    assert 'TopicName: !Sub "${AWS::StackName}-ops-alerts"' in template_text
    assert "OpsAlertsTopicArn:" in template_text

    assert "ServeApiErrorsAlarm:" in template_text
    assert "PipelineFailedAlarm:" in template_text
    assert "Type: AWS::CloudWatch::Alarm" in template_text
    assert "MetricName: Errors" in template_text
    assert "MetricName: ExecutionsFailed" in template_text
    assert template_text.count("AlarmActions:") >= 2
    assert template_text.count("- !Ref OpsAlertsTopic") >= 2

    # Edge cost-DoS throttling on AtlasHttpApi (no ReservedConcurrentExecutions)
    assert "DefaultRouteSettings:" in template_text
    assert "ThrottlingBurstLimit: 25" in template_text
    assert "ThrottlingRateLimit: 10" in template_text
    assert '"POST /v1/explain":' in template_text
    assert "ThrottlingBurstLimit: 5" in template_text
    assert "ThrottlingRateLimit: 2" in template_text
    assert "ReservedConcurrentExecutions" not in template_text

    # CI workflow covers backend (ruff + pytest) and frontend (test + tsc + build)
    ci_text = (root / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    assert "uv sync" in ci_text
    assert "uv run ruff check ." in ci_text
    assert "uv run pytest -v" in ci_text
    assert "npm ci" in ci_text
    assert "npm run test" in ci_text
    assert "npx tsc --noEmit" in ci_text
    assert "npm run build" in ci_text


def test_reducer_mvcc_quality_gate_aborts_active_swap(monkeypatch: pytest.MonkeyPatch) -> None:
    assert reducer.MIN_PROCESSED_SCENES == 30
    assert reducer.MAX_FAILED_SCENE_RATIO == pytest.approx(0.25)

    bucket = "test-atlas-bucket"
    table_name = "test-atlas-table"
    monkeypatch.setenv("ATLAS_BUCKET", bucket)
    monkeypatch.setenv("ATLAS_TABLE", table_name)

    fake_s3 = _FakeS3Client()
    fake_ddb = _FakeDynamoResource()
    monkeypatch.setattr(reducer, "get_s3_client", lambda: fake_s3)
    monkeypatch.setattr(reducer, "get_dynamodb_resource", lambda: fake_ddb)

    # Pre-seed an existing healthy ACTIVE snapshot that must remain untouched on failure.
    table = fake_ddb.Table(table_name)
    healthy_active = {
        "PK": "CITY#bengaluru",
        "SK": "ACTIVE",
        "active_run_id": "bengaluru-healthy-prev",
        "s3_prefix": "runs/bengaluru-healthy-prev",
    }
    table.put_item(Item=healthy_active)

    def _seed_map_results(run_id: str, processed: int, failed: int) -> str:
        rw_prefix = f"runs/{run_id}/map-results/exec-1"
        succ_key = f"{rw_prefix}/SUCCEEDED_0.json"
        fail_key = f"{rw_prefix}/FAILED_0.json"
        man_key = f"{rw_prefix}/manifest.json"
        succ_items = [
            {
                "Output": json.dumps(
                    {
                        "status": "PROCESSED",
                        "scene_id": f"S2_{i}",
                        "year": 2024,
                        "season": "monsoon",
                        "bands_opened": 4,
                        "elapsed_ms": 100.0,
                        "archive_bytes": 1000,
                    }
                )
            }
            for i in range(processed)
        ]
        fail_items = [{"Error": "Timeout"} for _ in range(failed)]
        fake_s3.put_object(bucket, succ_key, json.dumps(succ_items))
        fake_s3.put_object(bucket, fail_key, json.dumps(fail_items))
        fake_s3.put_object(
            bucket,
            man_key,
            json.dumps(
                {
                    "DestinationBucket": bucket,
                    "ResultFiles": {
                        "SUCCEEDED": [{"Key": succ_key}],
                        "FAILED": [{"Key": fail_key}],
                    },
                }
            ),
        )
        return man_key

    # Case 1: processed < MIN_PROCESSED_SCENES (29 < 30)
    run_low = "bengaluru-20261219-lowproc"
    man_low = _seed_map_results(run_low, processed=29, failed=0)
    with pytest.raises(RuntimeError, match="quality gate failed"):
        reducer.handler(
            {
                "run_id": run_low,
                "city": "bengaluru",
                "total_planned": 35,
                "map_result": {"ResultWriterDetails": {"Bucket": bucket, "Key": man_low}},
            }
        )
    assert table.items[(f"RUN#{run_low}", "META")]["status"] == "FAILED_QUALITY_GATE"
    assert table.items[("CITY#bengaluru", "ACTIVE")]["active_run_id"] == "bengaluru-healthy-prev"

    # Case 2: failed / planned > MAX_FAILED_SCENE_RATIO (15 / 50 = 0.30 > 0.25)
    run_fail_ratio = "bengaluru-20261219-highfail"
    man_fail = _seed_map_results(run_fail_ratio, processed=35, failed=15)
    with pytest.raises(RuntimeError, match="quality gate failed"):
        reducer.handler(
            {
                "run_id": run_fail_ratio,
                "city": "bengaluru",
                "total_planned": 50,
                "map_result": {"ResultWriterDetails": {"Bucket": bucket, "Key": man_fail}},
            }
        )
    assert table.items[(f"RUN#{run_fail_ratio}", "META")]["status"] == "FAILED_QUALITY_GATE"
    assert table.items[("CITY#bengaluru", "ACTIVE")]["active_run_id"] == "bengaluru-healthy-prev"

    # Boundary pass check: processed=30, failed=10, planned=40 (ratio=0.25)
    passed, ratio = reducer._passes_publish_quality_gate(30, 10, 40)
    assert passed is True
    assert ratio == pytest.approx(0.25)
