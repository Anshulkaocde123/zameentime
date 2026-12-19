from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import boto3
import numpy as np
import pytest
import rasterio
from botocore.config import Config
from botocore.exceptions import ClientError
from rasterio.errors import RasterioIOError
from rasterio.session import AWSSession
from rasterio.windows import Window

from backend.core.config import BENGALURU_BBOX, CALIBRATION_POINTS
from backend.core.grid import BENGALURU_GRID
from backend.core.physics import wilson_interval
from backend.lambdas import _query_core, reducer, serve_api
from backend.lambdas._aws import to_dynamodb_safe


class _FakeS3Body:
    def __init__(self, data: bytes) -> None:
        self._data = data

    def read(self) -> bytes:
        return self._data


class _FakeS3Client:
    """In-memory S3 stub with genuine botocore SigV4 presigned GET URL generation."""

    def __init__(self, region: str = "us-west-2") -> None:
        self.objects: dict[tuple[str, str], bytes] = {}
        self.get_calls: list[tuple[str, str]] = []
        self.presign_calls: list[tuple[str, str, int]] = []
        self._real_presigner = boto3.client(
            "s3",
            region_name=region,
            config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "virtual"},
            ),
        )

    def put_object(self, Bucket: str, Key: str, Body: bytes | str) -> None:
        self.objects[(Bucket, Key)] = Body.encode("utf-8") if isinstance(Body, str) else bytes(Body)

    def get_object(self, Bucket: str, Key: str) -> dict[str, Any]:
        self.get_calls.append((Bucket, Key))
        if (Bucket, Key) not in self.objects:
            raise ClientError(
                {"Error": {"Code": "NoSuchKey", "Message": "The specified key does not exist."}},
                "GetObject",
            )
        return {"Body": _FakeS3Body(self.objects[(Bucket, Key)])}

    def generate_presigned_url(
        self,
        ClientMethod: str,
        Params: dict[str, Any],
        ExpiresIn: int = 3600,
    ) -> str:
        assert ClientMethod == "get_object"
        self.presign_calls.append((Params["Bucket"], Params["Key"], ExpiresIn))
        return self._real_presigner.generate_presigned_url(
            ClientMethod,
            Params=Params,
            ExpiresIn=ExpiresIn,
        )


class _FakeDynamoTable:
    def __init__(self) -> None:
        self.items: dict[tuple[str, str], dict[str, Any]] = {}
        self.get_calls: list[tuple[str, str]] = []

    def put_raw(self, item: dict[str, Any]) -> None:
        converted = to_dynamodb_safe(item)
        self.items[(str(converted["PK"]), str(converted["SK"]))] = converted

    def get_item(self, Key: dict[str, str]) -> dict[str, Any]:
        pk_sk = (str(Key["PK"]), str(Key["SK"]))
        self.get_calls.append(pk_sk)
        item = self.items.get(pk_sk)
        if item is None:
            return {}
        return {"Item": item}


class _FakeDynamoResource:
    def __init__(self) -> None:
        self.tables: dict[str, _FakeDynamoTable] = {}

    def Table(self, name: str) -> _FakeDynamoTable:
        if name not in self.tables:
            self.tables[name] = _FakeDynamoTable()
        return self.tables[name]


class _SpyDataset:
    """Proxy around a real rasterio DatasetReader that records windowed reads."""

    def __init__(self, inner: Any, recorded_reads: list[dict[str, Any]]) -> None:
        self._inner = inner
        self._recorded_reads = recorded_reads

    def read(self, indexes: Any = None, window: Window | None = None, **kwargs: Any) -> np.ndarray:
        self._recorded_reads.append(
            {
                "indexes": indexes,
                "window": window,
                "shape": (
                    int(window.height) if window is not None else self._inner.height,
                    int(window.width) if window is not None else self._inner.width,
                ),
            }
        )
        if indexes is None:
            return self._inner.read(window=window, **kwargs)
        return self._inner.read(indexes, window=window, **kwargs)

    @property
    def closed(self) -> bool:
        return bool(self._inner.closed)

    @property
    def height(self) -> int:
        return int(self._inner.height)

    @property
    def width(self) -> int:
        return int(self._inner.width)

    def close(self) -> None:
        self._inner.close()


def _http_v2_event(
    method: str,
    path: str,
    query: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    event: dict[str, Any] = {
        "version": "2.0",
        "routeKey": f"{method} {path}",
        "rawPath": path,
        "queryStringParameters": query,
        "requestContext": {
            "stage": "$default",
            "http": {
                "method": method,
                "path": path,
            },
        },
    }
    if headers is not None:
        event["headers"] = headers
    return event


def _build_12_band_cog(
    out_path: Path,
    *,
    fill_monsoon_water: int = 0,
    fill_monsoon_valid: int = 10,
    fill_dry_water: int = 0,
    fill_dry_valid: int = 10,
    overrides: dict[tuple[int, int], dict[str, int]] | None = None,
) -> Path:
    shape = BENGALURU_GRID.shape
    bands: dict[str, np.ndarray] = {
        "monsoon_water": np.full(shape, fill_monsoon_water, dtype=np.uint16),
        "monsoon_valid": np.full(shape, fill_monsoon_valid, dtype=np.uint16),
        "dry_water": np.full(shape, fill_dry_water, dtype=np.uint16),
        "dry_valid": np.full(shape, fill_dry_valid, dtype=np.uint16),
    }
    for year in reducer.HYDROLOGICAL_YEARS:
        bands[f"{year}_monsoon_water"] = np.zeros(shape, dtype=np.uint16)
        bands[f"{year}_monsoon_valid"] = np.full(shape, 2, dtype=np.uint16)

    if overrides:
        for (r, c), vals in overrides.items():
            for k, v in vals.items():
                bands[k][r, c] = v

    return reducer.write_master_cog(out_path, bands, BENGALURU_GRID)


def _seed_active_run(
    fake_ddb: _FakeDynamoResource,
    fake_s3: _FakeS3Client,
    *,
    table_name: str,
    bucket: str,
    run_id: str,
    cog_path: Path,
    hotspots: list[dict[str, Any]],
    embed_summary_in_active: bool = True,
) -> dict[str, Any]:
    master_cog_key = f"runs/{run_id}/master_atlas.tif"
    overlay_keys = {
        name: f"runs/{run_id}/overlays/{name}.png" for name in serve_api.OVERLAY_NAMES
    }
    overlay_corners = {
        "top_left": [77.577, 13.062],
        "top_right": [77.782, 13.062],
        "bottom_right": [77.782, 12.877],
        "bottom_left": [77.577, 12.877],
    }
    calibration_validation = reducer.sample_calibration_points_from_cog(cog_path, BENGALURU_GRID)
    summary = {
        "run_id": run_id,
        "city": "bengaluru",
        "generated_at": "2026-12-19T10:00:00+00:00",
        "planned": 48,
        "processed": 36,
        "skipped_cloudy": 12,
        "failed": 0,
        "bands_saved_by_scl_pushdown": 36,
        "total_worker_seconds": 144.25,
        "mean_worker_ms": 3005.2,
        "archive_gb_scanned": 12.3456,
        "master_cog_key": master_cog_key,
        "overlay_keys": overlay_keys,
        "overlay_corners": overlay_corners,
        "hotspots_key": f"runs/{run_id}/hotspots.json",
        "hotspots_count": len(hotspots),
        "calibration_validation": calibration_validation,
    }

    fake_s3.put_object(bucket, f"runs/{run_id}/summary.json", json.dumps(summary))
    fake_s3.put_object(bucket, f"runs/{run_id}/hotspots.json", json.dumps(hotspots))

    table = fake_ddb.Table(table_name)
    table.put_raw(
        {
            "PK": f"RUN#{run_id}",
            "SK": "META",
            "run_id": run_id,
            "city": "bengaluru",
            "status": "COMPLETED",
            "completed_at": "2026-12-19T10:00:00+00:00",
            "master_cog_key": master_cog_key,
            "summary_key": f"runs/{run_id}/summary.json",
            **summary,
        }
    )
    table.put_raw(
        {
            "PK": "CITY#bengaluru",
            "SK": "HOTSPOTS",
            "run_id": run_id,
            "updated_at": "2026-12-19T10:00:00+00:00",
            "count": len(hotspots),
            "hotspots": hotspots,
        }
    )
    active_item: dict[str, Any] = {
        "PK": "CITY#bengaluru",
        "SK": "ACTIVE",
        "active_run_id": run_id,
        "s3_prefix": f"runs/{run_id}",
        "overlay_corners": overlay_corners,
        "updated_at": "2026-12-19T10:00:00+00:00",
    }
    if embed_summary_in_active:
        active_item["summary"] = summary
    table.put_raw(active_item)
    return summary


@pytest.fixture(autouse=True)
def _clean_serve_env(monkeypatch: pytest.MonkeyPatch) -> Any:
    serve_api.clear_caches()
    serve_api.get_s3_client.cache_clear()
    serve_api.get_dynamodb_resource.cache_clear()

    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "AKIATESTLAMBDA123456")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "secret-test-lambda-key")
    monkeypatch.setenv("AWS_SESSION_TOKEN", "sts-session-token-lambda")
    monkeypatch.setenv("AWS_REGION", "us-west-2")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-west-2")
    monkeypatch.setenv("ATLAS_BUCKET", "test-atlas-bucket")
    monkeypatch.setenv("ATLAS_TABLE", "test-atlas-table")
    monkeypatch.setenv("MAX_CONCURRENCY", "50")
    monkeypatch.delenv("AWS_NO_SIGN_REQUEST", raising=False)

    yield

    serve_api.clear_caches()
    if hasattr(serve_api.get_s3_client, "cache_clear"):
        serve_api.get_s3_client.cache_clear()
    if hasattr(serve_api.get_dynamodb_resource, "cache_clear"):
        serve_api.get_dynamodb_resource.cache_clear()


@pytest.fixture
def mocked_aws(monkeypatch: pytest.MonkeyPatch) -> tuple[_FakeS3Client, _FakeDynamoResource]:
    fake_s3 = _FakeS3Client(region="us-west-2")
    fake_ddb = _FakeDynamoResource()
    monkeypatch.setattr(serve_api, "get_s3_client", lambda: fake_s3)
    monkeypatch.setattr(serve_api, "get_dynamodb_resource", lambda: fake_ddb)
    return fake_s3, fake_ddb


def test_http_api_v2_cors_preflight_and_routing_errors(
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    opt_allowed = serve_api.handler(
        _http_v2_event("OPTIONS", "/v1/query", headers={"Origin": "https://zameentime.amplify.app"})
    )
    assert opt_allowed["statusCode"] == 204
    assert opt_allowed["headers"]["Access-Control-Allow-Origin"] == "https://zameentime.amplify.app"
    assert opt_allowed["headers"]["Vary"] == "Origin"
    assert opt_allowed["headers"]["X-Content-Type-Options"] == "nosniff"
    assert opt_allowed["headers"]["Access-Control-Allow-Methods"] == "GET, OPTIONS"
    assert opt_allowed["headers"]["Access-Control-Allow-Headers"] == "Content-Type"

    opt_local = serve_api.handler(
        _http_v2_event("OPTIONS", "/v1/query", headers={"origin": "http://localhost:5173"})
    )
    assert opt_local["headers"]["Access-Control-Allow-Origin"] == "http://localhost:5173"

    opt_evil = serve_api.handler(
        _http_v2_event("OPTIONS", "/v1/query", headers={"Origin": "https://evil.example.com"})
    )
    assert opt_evil["statusCode"] == 204
    assert "Access-Control-Allow-Origin" not in opt_evil["headers"]
    assert opt_evil["headers"]["Vary"] == "Origin"

    opt_absent = serve_api.handler(_http_v2_event("OPTIONS", "/v1/query"))
    assert "Access-Control-Allow-Origin" not in opt_absent["headers"]
    assert opt_absent["headers"]["Vary"] == "Origin"

    post_resp = serve_api.handler(
        _http_v2_event("POST", "/v1/query", headers={"Origin": "https://zameentime.amplify.app"})
    )
    assert post_resp["statusCode"] == 405
    assert json.loads(post_resp["body"])["error"] == "METHOD_NOT_ALLOWED"
    assert post_resp["headers"]["Access-Control-Allow-Origin"] == "https://zameentime.amplify.app"
    assert post_resp["headers"]["X-Content-Type-Options"] == "nosniff"
    assert post_resp["headers"]["Cache-Control"] == "no-store"

    not_found = serve_api.handler(_http_v2_event("GET", "/v1/does-not-exist"))
    assert not_found["statusCode"] == 404
    assert json.loads(not_found["body"])["error"] == "NOT_FOUND"
    assert not_found["headers"]["X-Content-Type-Options"] == "nosniff"
    assert not_found["headers"]["Cache-Control"] == "no-store"

    bad_city = serve_api.handler(_http_v2_event("GET", "/v1/atlas", {"city": "mumbai"}))
    assert bad_city["statusCode"] == 400
    assert json.loads(bad_city["body"])["error"] == "UNSUPPORTED_CITY"

    xss_city = serve_api.handler(
        _http_v2_event(
            "GET",
            "/v1/query",
            {"city": "<script>alert(1)</script>", "lat": "12.9369", "lon": "77.6685"},
            headers={"Origin": "https://evil.example.com"},
        )
    )
    assert xss_city["statusCode"] == 400
    assert json.loads(xss_city["body"])["error"] == "UNSUPPORTED_CITY"
    assert "<script>" not in xss_city["body"]
    assert "alert(1)" not in xss_city["body"]
    assert "Access-Control-Allow-Origin" not in xss_city["headers"]
    assert xss_city["headers"]["X-Content-Type-Options"] == "nosniff"
    assert xss_city["headers"]["Cache-Control"] == "no-store"


def test_health_endpoint_with_and_without_active_run(
    tmp_path: Path,
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    fake_s3, fake_ddb = mocked_aws

    resp_cold = serve_api.handler(_http_v2_event("GET", "/v1/health"))
    assert resp_cold["statusCode"] == 200
    body_cold = json.loads(resp_cold["body"])
    assert body_cold == {
        "status": "ok",
        "region": "us-west-2",
        "active_run_id": None,
        "city": "bengaluru",
    }

    cog_path = _build_12_band_cog(tmp_path / "cog.tif")
    _seed_active_run(
        fake_ddb,
        fake_s3,
        table_name="test-atlas-table",
        bucket="test-atlas-bucket",
        run_id="bengaluru-20261219-100000",
        cog_path=cog_path,
        hotspots=[],
    )

    resp_warm = serve_api.handler(_http_v2_event("GET", "/v1/health"))
    assert resp_warm["statusCode"] == 200
    assert json.loads(resp_warm["body"]) == {
        "status": "ok",
        "region": "us-west-2",
        "active_run_id": "bengaluru-20261219-100000",
        "city": "bengaluru",
    }


def test_atlas_endpoint_sigv4_presigned_urls_and_s3_summary_fallback(
    tmp_path: Path,
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    fake_s3, fake_ddb = mocked_aws
    cog_path = _build_12_band_cog(tmp_path / "cog.tif")
    hotspots = [
        {
            "id": "hotspot-01",
            "centroid_lat": 12.9279,
            "centroid_lon": 77.6810,
            "area_hectares": 4.2,
            "mean_monsoon_freq": 0.75,
            "mean_dry_freq": 0.05,
            "mean_seasonal_delta": 0.70,
            "wilson_ci_low": 0.61,
            "wilson_ci_high": 0.85,
            "mean_valid_passes": 16.0,
        }
    ]

    # Omit embedded summary from ACTIVE to force S3 runs/<run_id>/summary.json fallback.
    _seed_active_run(
        fake_ddb,
        fake_s3,
        table_name="test-atlas-table",
        bucket="test-atlas-bucket",
        run_id="bengaluru-run-fallback",
        cog_path=cog_path,
        hotspots=hotspots,
        embed_summary_in_active=False,
    )

    resp = serve_api.handler(
        _http_v2_event(
            "GET",
            "/v1/atlas",
            {"city": "bengaluru"},
            headers={"Origin": "https://zameentime.amplify.app"},
        )
    )
    assert resp["statusCode"] == 200
    assert resp["headers"]["Content-Type"] == "application/json"
    assert resp["headers"]["X-Content-Type-Options"] == "nosniff"
    assert resp["headers"]["Access-Control-Allow-Origin"] == "https://zameentime.amplify.app"
    assert resp["headers"]["Vary"] == "Origin"

    body = json.loads(resp["body"])
    assert body["city"] == "bengaluru"
    assert body["active_run_id"] == "bengaluru-run-fallback"
    assert body["updated_at"] == "2026-12-19T10:00:00+00:00"
    assert body["overlay_expires_in"] == 21600
    assert set(body["overlay_urls"].keys()) == set(serve_api.OVERLAY_NAMES)
    assert set(body["calibration_points"].keys()) == set(CALIBRATION_POINTS.keys())
    assert body["hotspots"] == hotspots
    assert body["summary"]["planned"] == 48
    assert body["serve_ms"] >= 0.0

    # Verify fallback read summary.json from S3 and all 5 URLs use SigV4 with ExpiresIn=21600.
    assert ("test-atlas-bucket", "runs/bengaluru-run-fallback/summary.json") in fake_s3.get_calls
    for overlay_name, url in body["overlay_urls"].items():
        parsed = urlparse(url)
        qs = parse_qs(parsed.query)
        assert parsed.scheme == "https"
        assert parsed.netloc == "test-atlas-bucket.s3.us-west-2.amazonaws.com"
        assert parsed.path == f"/runs/bengaluru-run-fallback/overlays/{overlay_name}.png"
        assert qs["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
        assert qs["X-Amz-Expires"] == ["21600"]
        assert qs["X-Amz-Security-Token"] == ["sts-session-token-lambda"]


def test_query_o1_pixel_3x3_neighborhood_and_all_five_risk_tiers(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    fake_s3, fake_ddb = mocked_aws

    ulsoor_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["ulsoor_lake"])
    ecospace_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["ecospace_orr"])
    varthur_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["varthur_lake"])
    indira_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["indiranagar_control"])
    bellandur_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["bellandur_lake"])

    # Build a 3x3 neighborhood around ecospace_orr where background is (0/10 = 0.0),
    # center is 4/8 = 0.5, and 2 neighbors are 5/10 = 0.5 and 10/10 = 1.0 -> mean = (0.5+0.5+1.0)/9.
    e_r, e_c = ecospace_rc
    overrides: dict[tuple[int, int], dict[str, int]] = {
        ulsoor_rc: {
            "monsoon_water": 15,
            "monsoon_valid": 16,
            "dry_water": 8,
            "dry_valid": 10,
        },
        ecospace_rc: {
            "monsoon_water": 4,
            "monsoon_valid": 8,
            "dry_water": 0,
            "dry_valid": 6,
            "2023_monsoon_water": 1,
            "2023_monsoon_valid": 2,
            "2024_monsoon_water": 2,
            "2024_monsoon_valid": 2,
            "2025_monsoon_water": 1,
            "2025_monsoon_valid": 2,
            "2026_monsoon_water": 0,
            "2026_monsoon_valid": 2,
        },
        (e_r - 1, e_c): {"monsoon_water": 5, "monsoon_valid": 10},
        (e_r, e_c + 1): {"monsoon_water": 10, "monsoon_valid": 10},
        varthur_rc: {
            "monsoon_water": 1,
            "monsoon_valid": 3,
            "dry_water": 1,
            "dry_valid": 3,
        },
        indira_rc: {
            "monsoon_water": 0,
            "monsoon_valid": 15,
            "dry_water": 0,
            "dry_valid": 10,
        },
        bellandur_rc: {
            "monsoon_water": 1,
            "monsoon_valid": 1,
            "dry_water": 4,
            "dry_valid": 4,
        },
        (0, 0): {"monsoon_water": 8, "monsoon_valid": 10},
        (0, 1): {"monsoon_water": 4, "monsoon_valid": 10},
    }

    cog_path = _build_12_band_cog(tmp_path / "master_atlas.tif", overrides=overrides)
    hotspots = [
        {
            "id": "hotspot-01",
            "centroid_lat": 12.9285,
            "centroid_lon": 77.6815,
            "area_hectares": 3.6,
            "mean_seasonal_delta": 0.6,
        },
        {
            "id": "hotspot-02",
            "centroid_lat": 12.9818,
            "centroid_lon": 77.6203,
            "area_hectares": 2.4,
            "mean_seasonal_delta": 0.4,
        },
    ]
    run_id = "bengaluru-20261219-120000"
    _seed_active_run(
        fake_ddb,
        fake_s3,
        table_name="test-atlas-table",
        bucket="test-atlas-bucket",
        run_id=run_id,
        cog_path=cog_path,
        hotspots=hotspots,
    )

    captured_envs: list[dict[str, Any]] = []
    recorded_reads: list[dict[str, Any]] = []
    opened_uris: list[str] = []
    real_env = rasterio.Env
    real_open = rasterio.open

    def spy_env(*args: Any, **kwargs: Any) -> Any:
        captured_envs.append({"args": args, "kwargs": kwargs})
        return real_env(*args, **kwargs)

    def spy_open(uri: Any, *args: Any, **kwargs: Any) -> Any:
        opened_uris.append(uri)
        expected_uri = f"/vsis3/test-atlas-bucket/runs/{run_id}/master_atlas.tif"
        target = str(cog_path) if uri == expected_uri else uri
        return _SpyDataset(real_open(target, *args, **kwargs), recorded_reads)

    monkeypatch.setattr(serve_api.rasterio, "Env", spy_env)
    monkeypatch.setattr(serve_api.rasterio, "open", spy_open)

    # Query 1 (cold): Ecospace -> HIGH_SEASONAL_EXPANSION + MODERATE confidence
    e_lat, e_lon = CALIBRATION_POINTS["ecospace_orr"]
    resp = serve_api.handler(
        _http_v2_event("GET", "/v1/query", {"lat": str(e_lat), "lon": str(e_lon)})
    )
    assert resp["statusCode"] == 200
    body = json.loads(resp["body"])

    # Verify private S3 GDAL auth configuration (AWSSession + no AWS_NO_SIGN_REQUEST).
    assert len(captured_envs) == 1
    env_session = captured_envs[0]["args"][0]
    env_opts = captured_envs[0]["kwargs"]
    assert isinstance(env_session, AWSSession)
    assert env_session.unsigned is False
    assert env_session.credentials["aws_session_token"] == "sts-session-token-lambda"
    assert "AWS_NO_SIGN_REQUEST" not in env_opts
    assert "AWS_NO_SIGN_REQUEST" not in env_session.get_credential_options()
    assert env_opts == {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "VSI_CACHE": "TRUE",
        "VSI_CACHE_SIZE": "67108864",
    }

    assert opened_uris == [f"/vsis3/test-atlas-bucket/runs/{run_id}/master_atlas.tif"]
    assert len(recorded_reads) == 2
    assert recorded_reads[0]["window"] == Window(e_c, e_r, 1, 1)
    assert recorded_reads[0]["shape"] == (1, 1)
    assert recorded_reads[1]["window"] == Window(e_c - 1, e_r - 1, 3, 3)
    assert recorded_reads[1]["shape"] == (3, 3)

    expected_m = wilson_interval(4, 8)
    expected_d = wilson_interval(0, 6)
    assert body["monsoon_water_count"] == 4
    assert body["monsoon_valid_count"] == 8
    assert body["monsoon_freq"] == pytest.approx(round(expected_m[0], 4))
    assert body["monsoon_wilson_ci"] == [round(expected_m[1], 4), round(expected_m[2], 4)]
    assert body["dry_water_count"] == 0
    assert body["dry_valid_count"] == 6
    assert body["dry_freq"] == pytest.approx(0.0)
    assert body["dry_wilson_ci"] == [0.0, round(expected_d[2], 4)]
    assert body["seasonal_delta"] == pytest.approx(0.5)
    assert body["yearly_monsoon"] == {
        "2023": {"water": 1, "valid": 2, "freq": 0.5},
        "2024": {"water": 2, "valid": 2, "freq": 1.0},
        "2025": {"water": 1, "valid": 2, "freq": 0.5},
        "2026": {"water": 0, "valid": 2, "freq": 0.0},
    }
    assert body["neighborhood_60m_mean_monsoon_freq"] == pytest.approx(round(2.0 / 9.0, 4))
    assert body["confidence_tier"] == "MODERATE"
    assert body["risk_class"] == "HIGH_SEASONAL_EXPANSION"
    assert body["nearest_hotspot"]["id"] == "hotspot-01"
    assert body["nearest_hotspot"]["distance_km"] < 0.2
    assert body["telemetry"]["mvcc_cache_hit"] is False
    assert body["telemetry"]["active_run_id"] == run_id
    assert body["telemetry"]["pixel_row"] == e_r
    assert body["telemetry"]["pixel_col"] == e_c
    assert body["telemetry"]["cog_read_ms"] >= 0.0
    assert body["telemetry"]["total_ms"] >= body["telemetry"]["cog_read_ms"]

    # Remaining 4 risk/confidence tiers (all warm MVCC + open COG handle hits < 50ms)
    expectations = [
        ("ulsoor_lake", "PERMANENT_WATER", "HIGH", "hotspot-02"),
        ("varthur_lake", "MODERATE_SEASONAL_WATER", "LOW", "hotspot-01"),
        ("indiranagar_control", "LOW_SIGNAL_DRY", "HIGH", "hotspot-02"),
        ("bellandur_lake", "INSUFFICIENT_DATA", "INSUFFICIENT_DATA", "hotspot-01"),
    ]
    for pt_name, exp_risk, exp_conf, exp_hs in expectations:
        lat, lon = CALIBRATION_POINTS[pt_name]
        r_warm = serve_api.handler(
            _http_v2_event("GET", "/v1/query", {"lat": str(lat), "lon": str(lon)})
        )
        assert r_warm["statusCode"] == 200
        b_warm = json.loads(r_warm["body"])
        assert b_warm["risk_class"] == exp_risk
        assert b_warm["confidence_tier"] == exp_conf
        assert b_warm["nearest_hotspot"]["id"] == exp_hs
        assert b_warm["telemetry"]["mvcc_cache_hit"] is True
        assert b_warm["telemetry"]["total_ms"] < 50.0

    # Verify COG was opened ONLY ONCE across all 5 queries!
    assert len(opened_uris) == 1

    # Edge clamping test at top-left pixel (row=0, col=0) -> 2x2 neighborhood (0.8+0.4+0+0)/4 = 0.3
    recorded_reads.clear()
    corner_lat, corner_lon = BENGALURU_GRID.rowcol_to_latlon(0, 0)
    corner_resp = serve_api.handler(
        _http_v2_event("GET", "/v1/query", {"lat": str(corner_lat), "lon": str(corner_lon)})
    )
    assert corner_resp["statusCode"] == 200
    corner_body = json.loads(corner_resp["body"])
    assert recorded_reads[1]["window"] == Window(0, 0, 2, 2)
    assert recorded_reads[1]["shape"] == (2, 2)
    assert corner_body["neighborhood_60m_mean_monsoon_freq"] == pytest.approx(0.3)


def test_query_out_of_bounds_and_invalid_coordinates(
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    outside_cases = [
        {"lat": "12.5000", "lon": "77.6500"},
        {"lat": "13.2000", "lon": "77.6500"},
        {"lat": "12.9500", "lon": "78.1000"},
        {"lat": "nan", "lon": "77.6500"},
        {"lat": "inf", "lon": "77.6500"},
        {"lat": "not-a-number", "lon": "77.6500"},
        {"lat": "<script>alert(1)</script>", "lon": "77.6500"},
        {"lat": "12.9500", "lon": "<script>alert(1)</script>"},
        {},
    ]
    for params in outside_cases:
        resp = serve_api.handler(_http_v2_event("GET", "/v1/query", params))
        assert resp["statusCode"] == 400
        assert "Access-Control-Allow-Origin" not in resp["headers"]
        assert resp["headers"]["Vary"] == "Origin"
        assert resp["headers"]["X-Content-Type-Options"] == "nosniff"
        assert resp["headers"]["Cache-Control"] == "no-store"
        assert "<script>" not in resp["body"]
        body = json.loads(resp["body"])
        assert body["error"] == "OUT_OF_BOUNDS"
        assert body["bounds"]["min_lon"] == BENGALURU_BBOX[0]
        assert body["bounds"]["max_lat"] == BENGALURU_BBOX[3]


def test_mvcc_cache_invalidation_and_dataset_swap_on_run_change(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    fake_s3, fake_ddb = mocked_aws
    ulsoor_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["ulsoor_lake"])
    u_lat, u_lon = CALIBRATION_POINTS["ulsoor_lake"]

    cog_1 = _build_12_band_cog(
        tmp_path / "run1.tif",
        overrides={
            ulsoor_rc: {"monsoon_water": 2, "monsoon_valid": 10, "dry_water": 0, "dry_valid": 4}
        },
    )
    cog_2 = _build_12_band_cog(
        tmp_path / "run2.tif",
        overrides={
            ulsoor_rc: {"monsoon_water": 9, "monsoon_valid": 10, "dry_water": 8, "dry_valid": 10}
        },
    )

    _seed_active_run(
        fake_ddb,
        fake_s3,
        table_name="test-atlas-table",
        bucket="test-atlas-bucket",
        run_id="run-1",
        cog_path=cog_1,
        hotspots=[{"id": "hotspot-run1", "centroid_lat": 12.98, "centroid_lon": 77.62}],
    )

    clock = [1000.0]
    monkeypatch.setattr(serve_api.time, "monotonic", lambda: clock[0])

    opened_datasets: list[tuple[str, Any]] = []
    real_open = rasterio.open

    def spy_open(uri: Any, *args: Any, **kwargs: Any) -> Any:
        if isinstance(uri, str) and uri.startswith("/vsis3/"):
            local = cog_1 if "run-1" in uri else cog_2
            ds = real_open(local, *args, **kwargs)
            opened_datasets.append((uri, ds))
            return ds
        return real_open(uri, *args, **kwargs)

    monkeypatch.setattr(serve_api.rasterio, "open", spy_open)

    query_ev = _http_v2_event("GET", "/v1/query", {"lat": str(u_lat), "lon": str(u_lon)})

    # 1. Cold read -> loads run-1 from DynamoDB & opens run-1 COG
    r1 = json.loads(serve_api.handler(query_ev)["body"])
    assert r1["telemetry"]["active_run_id"] == "run-1"
    assert r1["telemetry"]["mvcc_cache_hit"] is False
    assert r1["monsoon_water_count"] == 2
    assert r1["nearest_hotspot"]["id"] == "hotspot-run1"

    table = fake_ddb.Table("test-atlas-table")
    ddb_calls_after_cold = len(table.get_calls)

    # 2. Swap active run in DynamoDB while clock is still within 30s TTL
    _seed_active_run(
        fake_ddb,
        fake_s3,
        table_name="test-atlas-table",
        bucket="test-atlas-bucket",
        run_id="run-2",
        cog_path=cog_2,
        hotspots=[{"id": "hotspot-run2", "centroid_lat": 12.93, "centroid_lon": 77.67}],
    )
    clock[0] = 1020.0  # +20s < 30s TTL
    r2 = json.loads(serve_api.handler(query_ev)["body"])
    assert r2["telemetry"]["active_run_id"] == "run-1"
    assert r2["telemetry"]["mvcc_cache_hit"] is True
    assert len(table.get_calls) == ddb_calls_after_cold  # 0 DDB calls on cache hit

    # 3. Advance clock past 30s TTL -> refreshes ACTIVE, switches to run-2, closes run-1 handle
    clock[0] = 1031.0  # +31s >= 30s TTL
    r3 = json.loads(serve_api.handler(query_ev)["body"])
    assert r3["telemetry"]["active_run_id"] == "run-2"
    assert r3["telemetry"]["mvcc_cache_hit"] is False
    assert r3["monsoon_water_count"] == 9
    assert r3["risk_class"] == "PERMANENT_WATER"
    assert r3["nearest_hotspot"]["id"] == "hotspot-run2"
    assert len(opened_datasets) == 2
    assert opened_datasets[0][1].closed is True
    assert opened_datasets[1][1].closed is False


def test_runs_endpoint_returns_meta_and_xray_telemetry(
    tmp_path: Path,
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    fake_s3, fake_ddb = mocked_aws
    cog_path = _build_12_band_cog(tmp_path / "cog.tif")
    _seed_active_run(
        fake_ddb,
        fake_s3,
        table_name="test-atlas-table",
        bucket="test-atlas-bucket",
        run_id="bengaluru-run-xray",
        cog_path=cog_path,
        hotspots=[],
    )

    resp = serve_api.handler(_http_v2_event("GET", "/v1/runs", {"city": "bengaluru"}))
    assert resp["statusCode"] == 200
    body = json.loads(resp["body"])
    assert body["city"] == "bengaluru"
    assert body["active_run_id"] == "bengaluru-run-xray"
    assert body["meta"]["PK"] == "RUN#bengaluru-run-xray"
    assert body["meta"]["SK"] == "META"
    assert body["meta"]["status"] == "COMPLETED"
    assert body["telemetry"] == {
        "planned": 48,
        "processed": 36,
        "skipped_cloudy": 12,
        "failed": 0,
        "bands_saved_by_scl_pushdown": 36,
        "archive_gb_scanned": pytest.approx(12.3456),
        "total_worker_seconds": pytest.approx(144.25),
        "mean_worker_ms": pytest.approx(3005.2),
        "concurrency": 50,
    }
    assert body["serve_ms"] >= 0.0


def test_sam_template_least_privilege_iam_and_dockerfile_gate() -> None:
    root = Path(__file__).resolve().parent.parent
    dockerfile_text = (root / "backend" / "Dockerfile").read_text(encoding="utf-8")
    template_text = (root / "template.yaml").read_text(encoding="utf-8")
    serve_api_text = (root / "backend" / "lambdas" / "serve_api.py").read_text(encoding="utf-8")

    # Zero AWS_NO_SIGN_REQUEST anywhere in Dockerfile, SAM template, or Serve API.
    assert "AWS_NO_SIGN_REQUEST" not in dockerfile_text
    assert "AWS_NO_SIGN_REQUEST" not in template_text
    assert "AWS_NO_SIGN_REQUEST" not in serve_api_text

    # Dockerfile build-time gate imports serve_api.
    assert "backend.lambdas.serve_api" in dockerfile_text

    # Extract ServeApiFunction block from template.yaml to verify least-privilege IAM & wiring.
    m = re.search(r"(?ms)^  ServeApiFunction:\n(.*?)^Outputs:\n", template_text)
    assert m is not None
    serve_block = m.group(1)

    assert "Type: AWS::Serverless::Function" in serve_block
    assert "PackageType: Image" in serve_block
    assert "MemorySize: 1024" in serve_block
    assert "Timeout: 30" in serve_block
    assert "Tracing: Active" in serve_block
    assert "backend.lambdas.serve_api.handler" in serve_block
    policies_match = re.search(r"(?ms)      Policies:\n(.*?)      Events:\n", serve_block)
    assert policies_match is not None
    policies_block = policies_match.group(1)
    assert "s3:GetObject" in policies_block
    assert "${AtlasBucket.Arn}/runs/*" in policies_block
    assert "dynamodb:GetItem" in policies_block
    assert "AtlasTable.Arn" in policies_block

    for forbidden_action in (
        "PutObject",
        "PutItem",
        "UpdateItem",
        "Delete",
        "ListBucket",
        "Scan",
        "Query",
        "s3:*",
        "dynamodb:*",
    ):
        assert forbidden_action not in policies_block

    for route in ("/v1/health", "/v1/atlas", "/v1/query", "/v1/runs"):
        assert f"Path: {route}" in serve_block

    assert "AtlasHttpApi:" in template_text
    assert "Type: AWS::Serverless::HttpApi" in template_text
    http_api_match = re.search(
        r"(?ms)^  AtlasHttpApi:\n(.*?)^  ExplainFunction:\n", template_text
    )
    assert http_api_match is not None
    http_api_block = http_api_match.group(1)
    assert "https://zameentime.amplify.app" in http_api_block
    assert "http://localhost:5173" in http_api_block
    assert "http://127.0.0.1:5173" in http_api_block
    assert "*" not in http_api_block
    assert "AllowHeaders:" in http_api_block
    assert "content-type" in http_api_block
    assert "Authorization" not in http_api_block
    assert "ApiBaseUrl:" in template_text


def test_cog_handle_ttl_and_single_retry_on_rasterio_io_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    mocked_aws: tuple[_FakeS3Client, _FakeDynamoResource],
) -> None:
    fake_s3, fake_ddb = mocked_aws
    ulsoor_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["ulsoor_lake"])
    u_lat, u_lon = CALIBRATION_POINTS["ulsoor_lake"]

    cog_path = _build_12_band_cog(
        tmp_path / "master_atlas.tif",
        overrides={
            ulsoor_rc: {"monsoon_water": 9, "monsoon_valid": 10, "dry_water": 8, "dry_valid": 10}
        },
    )
    run_id = "bengaluru-sts-retry"
    _seed_active_run(
        fake_ddb,
        fake_s3,
        table_name="test-atlas-table",
        bucket="test-atlas-bucket",
        run_id=run_id,
        cog_path=cog_path,
        hotspots=[],
    )

    clock = [1000.0]
    monkeypatch.setattr(_query_core.time, "monotonic", lambda: clock[0])

    session_count = [0]
    real_session_cls = boto3.Session

    def spy_session(*args: Any, **kwargs: Any) -> Any:
        session_count[0] += 1
        return real_session_cls(*args, **kwargs)

    monkeypatch.setattr(_query_core.boto3, "Session", spy_session)

    class _FailingThenHealthyDataset:
        def __init__(self, inner: Any, fail_reads: bool) -> None:
            self._inner = inner
            self._fail_reads = fail_reads

        @property
        def closed(self) -> bool:
            return bool(self._inner.closed)

        @property
        def height(self) -> int:
            return int(self._inner.height)

        @property
        def width(self) -> int:
            return int(self._inner.width)

        def read(self, *args: Any, **kwargs: Any) -> Any:
            if self._fail_reads:
                raise RasterioIOError("Simulated expired STS credentials on /vsis3/")
            return self._inner.read(*args, **kwargs)

        def close(self) -> None:
            self._inner.close()

    opened_handles: list[_FailingThenHealthyDataset] = []
    fail_on_open_indices = {0}
    real_open = rasterio.open

    def spy_open(uri: Any, *args: Any, **kwargs: Any) -> Any:
        idx = len(opened_handles)
        ds = real_open(str(cog_path) if str(uri).startswith("/vsis3/") else uri, *args, **kwargs)
        wrapped = _FailingThenHealthyDataset(ds, fail_reads=(idx in fail_on_open_indices))
        opened_handles.append(wrapped)
        return wrapped

    monkeypatch.setattr(_query_core.rasterio, "open", spy_open)

    ev = _http_v2_event("GET", "/v1/query", {"lat": str(u_lat), "lon": str(u_lon)})

    # 1. First read fails with RasterioIOError -> closes handle, refreshes boto3.Session,
    # and retries once before succeeding.
    resp1 = serve_api.handler(ev)
    assert resp1["statusCode"] == 200
    body1 = json.loads(resp1["body"])
    assert body1["risk_class"] == "PERMANENT_WATER"
    assert len(opened_handles) == 2
    assert opened_handles[0].closed is True
    assert opened_handles[1].closed is False
    assert session_count[0] == 2

    # 2. Warm read within 900s COG TTL reuses handle #1 (0 new opens).
    clock[0] = 1015.0  # +15s (< 30s MVCC TTL and < 900s COG TTL)
    resp2 = serve_api.handler(ev)
    assert resp2["statusCode"] == 200
    assert len(opened_handles) == 2

    # 3. Advance past 900s COG_HANDLE_TTL_SECONDS -> closes handle #1 and opens fresh handle #2.
    assert _query_core.COG_HANDLE_TTL_SECONDS == 900.0
    clock[0] = 1905.0  # +905s (>= 900s COG TTL)
    resp3 = serve_api.handler(ev)
    assert resp3["statusCode"] == 200
    assert len(opened_handles) == 3
    assert opened_handles[1].closed is True
    assert opened_handles[2].closed is False

    # 4. If retry also raises RasterioIOError, handle is evicted and error propagates after 1 retry.
    fail_on_open_indices.update({3, 4})
    clock[0] = 2900.0
    with pytest.raises(RasterioIOError):
        serve_api.handler(ev)
    assert len(opened_handles) == 5
    assert opened_handles[3].closed is True
    assert opened_handles[4].closed is True
