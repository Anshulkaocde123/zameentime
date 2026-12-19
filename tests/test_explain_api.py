from __future__ import annotations

import base64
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

from backend.core.config import BENGALURU_BBOX, CALIBRATION_POINTS
from backend.core.grid import BENGALURU_GRID
from backend.lambdas import _query_core, explain_api, reducer
from backend.lambdas._aws import to_dynamodb_safe


class _FakeS3Body:
    def __init__(self, data: bytes) -> None:
        self._data = data

    def read(self) -> bytes:
        return self._data

    def close(self) -> None:
        return None


class _FakeS3Client:
    """In-memory S3 stub supporting get/head/put metadata and SigV4 presigned URLs."""

    def __init__(self, region: str = "us-west-2", *, missing_as_403: bool = False) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}
        self.object_meta: dict[tuple[str, str], dict[str, Any]] = {}
        self.get_calls: list[tuple[str, str]] = []
        self.head_calls: list[tuple[str, str]] = []
        self.put_calls: list[dict[str, Any]] = []
        self.presign_calls: list[tuple[str, str, int]] = []
        self._missing_as_403 = missing_as_403
        self._real_presigner = boto3.client(
            "s3",
            region_name=region,
            config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "virtual"},
            ),
        )

    def _raise_missing(self, op_name: str) -> None:
        if self._missing_as_403:
            raise ClientError(
                {
                    "Error": {"Code": "AccessDenied", "Message": "Access Denied"},
                    "ResponseMetadata": {"HTTPStatusCode": 403},
                },
                op_name,
            )
        raise ClientError(
            {
                "Error": {"Code": "NoSuchKey", "Message": "The specified key does not exist."},
                "ResponseMetadata": {"HTTPStatusCode": 404},
            },
            op_name,
        )

    def put_object(
        self,
        Bucket: str,
        Key: str,
        Body: bytes | str,
        ContentType: str | None = None,
        CacheControl: str | None = None,
    ) -> None:
        payload = Body.encode("utf-8") if isinstance(Body, str) else bytes(Body)
        self.objects[(Bucket, Key)] = payload
        meta = {"ContentType": ContentType, "CacheControl": CacheControl}
        self.object_meta[(Bucket, Key)] = meta
        self.put_calls.append(
            {
                "Bucket": Bucket,
                "Key": Key,
                "Size": len(payload),
                "ContentType": ContentType,
                "CacheControl": CacheControl,
            }
        )

    def get_object(self, Bucket: str, Key: str) -> dict[str, Any]:
        self.get_calls.append((Bucket, Key))
        if (Bucket, Key) not in self.objects:
            self._raise_missing("GetObject")
        return {"Body": _FakeS3Body(self.objects[(Bucket, Key)])}

    def head_object(self, Bucket: str, Key: str) -> dict[str, Any]:
        self.head_calls.append((Bucket, Key))
        if (Bucket, Key) not in self.objects:
            self._raise_missing("HeadObject")
        return {"ContentLength": len(self.objects[(Bucket, Key)])}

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

    def put_raw(self, item: dict[str, Any]) -> None:
        converted = to_dynamodb_safe(item)
        self.items[(str(converted["PK"]), str(converted["SK"]))] = converted

    def get_item(self, Key: dict[str, str]) -> dict[str, Any]:
        item = self.items.get((str(Key["PK"]), str(Key["SK"])))
        return {"Item": item} if item is not None else {}


class _FakeDynamoResource:
    def __init__(self) -> None:
        self.tables: dict[str, _FakeDynamoTable] = {}

    def Table(self, name: str) -> _FakeDynamoTable:
        if name not in self.tables:
            self.tables[name] = _FakeDynamoTable()
        return self.tables[name]


class _FakeBedrockClient:
    def __init__(self, responses_by_lang: dict[str, str]) -> None:
        self.responses_by_lang = responses_by_lang
        self.calls: list[dict[str, Any]] = []

    def converse(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        user_text = kwargs["messages"][0]["content"][0]["text"]
        parsed_user = json.loads(user_text)
        lang = parsed_user["target_language"]
        raw_reply = self.responses_by_lang[lang]
        return {
            "output": {
                "message": {
                    "role": "assistant",
                    "content": [{"text": raw_reply}],
                }
            },
            "stopReason": "end_turn",
        }


class _FakePollyClient:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def synthesize_speech(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        lang_tag = str(kwargs.get("LanguageCode", "en-IN")).encode("utf-8")
        return {"AudioStream": _FakeS3Body(b"ID3-FAKE-MP3-" + lang_tag)}


def _http_v2_post(
    path: str,
    body: Any,
    *,
    method: str = "POST",
    b64: bool = False,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    raw_body = body if isinstance(body, str) else json.dumps(body)
    if b64:
        raw_body = base64.b64encode(raw_body.encode("utf-8")).decode("ascii")
    event: dict[str, Any] = {
        "version": "2.0",
        "routeKey": f"{method} {path}",
        "rawPath": path,
        "body": raw_body,
        "isBase64Encoded": b64,
        "requestContext": {
            "stage": "$default",
            "http": {"method": method, "path": path},
        },
    }
    if headers is not None:
        event["headers"] = headers
    return event


def _build_test_cog(out_path: Path) -> tuple[Path, tuple[int, int]]:
    shape = BENGALURU_GRID.shape
    bands: dict[str, np.ndarray] = {
        "monsoon_water": np.zeros(shape, dtype=np.uint16),
        "monsoon_valid": np.full(shape, 10, dtype=np.uint16),
        "dry_water": np.zeros(shape, dtype=np.uint16),
        "dry_valid": np.full(shape, 10, dtype=np.uint16),
    }
    for year in reducer.HYDROLOGICAL_YEARS:
        bands[f"{year}_monsoon_water"] = np.zeros(shape, dtype=np.uint16)
        bands[f"{year}_monsoon_valid"] = np.full(shape, 2, dtype=np.uint16)

    bellandur_rc = BENGALURU_GRID.latlon_to_rowcol(*CALIBRATION_POINTS["bellandur_lake"])
    r, c = bellandur_rc
    bands["monsoon_water"][r, c] = 7
    bands["monsoon_valid"][r, c] = 28
    bands["dry_water"][r, c] = 0
    bands["dry_valid"][r, c] = 23
    bands["2023_monsoon_water"][r, c] = 5
    bands["2023_monsoon_valid"][r, c] = 8
    bands["2024_monsoon_water"][r, c] = 0
    bands["2024_monsoon_valid"][r, c] = 7
    bands["2025_monsoon_water"][r, c] = 2
    bands["2025_monsoon_valid"][r, c] = 4
    bands["2026_monsoon_water"][r, c] = 0
    bands["2026_monsoon_valid"][r, c] = 9

    return reducer.write_master_cog(out_path, bands, BENGALURU_GRID), bellandur_rc


def _seed_run(
    fake_ddb: _FakeDynamoResource,
    fake_s3: _FakeS3Client,
    *,
    run_id: str,
) -> None:
    hotspots = [
        {
            "id": "hotspot-09",
            "centroid_lat": 12.9354,
            "centroid_lon": 77.6690,
            "area_hectares": 6.96,
            "mean_seasonal_delta": 0.2981,
            "mean_monsoon_freq": 0.3206,
            "mean_dry_freq": 0.0225,
        }
    ]
    fake_s3.put_object("test-atlas-bucket", f"runs/{run_id}/hotspots.json", json.dumps(hotspots))
    table = fake_ddb.Table("test-atlas-table")
    table.put_raw(
        {
            "PK": "CITY#bengaluru",
            "SK": "HOTSPOTS",
            "run_id": run_id,
            "hotspots": hotspots,
        }
    )
    table.put_raw(
        {
            "PK": "CITY#bengaluru",
            "SK": "ACTIVE",
            "active_run_id": run_id,
            "s3_prefix": f"runs/{run_id}",
            "master_cog_key": f"runs/{run_id}/master_atlas.tif",
        }
    )


@pytest.fixture(autouse=True)
def _clean_explain_env(monkeypatch: pytest.MonkeyPatch) -> Any:
    explain_api.clear_caches()
    _query_core.get_s3_client.cache_clear()
    _query_core.get_dynamodb_resource.cache_clear()
    explain_api.get_bedrock_client.cache_clear()
    explain_api.get_polly_client.cache_clear()

    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "AKIATESTLAMBDA123456")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "secret-test-lambda-key")
    monkeypatch.setenv("AWS_SESSION_TOKEN", "sts-session-token-lambda")
    monkeypatch.setenv("AWS_REGION", "us-west-2")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-west-2")
    monkeypatch.setenv("ATLAS_BUCKET", "test-atlas-bucket")
    monkeypatch.setenv("ATLAS_TABLE", "test-atlas-table")
    monkeypatch.setenv("BEDROCK_MODEL_ID", "us.amazon.nova-lite-v1:0")

    yield

    explain_api.clear_caches()
    if hasattr(_query_core.get_s3_client, "cache_clear"):
        _query_core.get_s3_client.cache_clear()
    if hasattr(_query_core.get_dynamodb_resource, "cache_clear"):
        _query_core.get_dynamodb_resource.cache_clear()
    if hasattr(explain_api.get_bedrock_client, "cache_clear"):
        explain_api.get_bedrock_client.cache_clear()
    if hasattr(explain_api.get_polly_client, "cache_clear"):
        explain_api.get_polly_client.cache_clear()


def test_explain_cors_method_and_validation_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_s3 = _FakeS3Client()
    fake_ddb = _FakeDynamoResource()
    monkeypatch.setattr(explain_api, "get_s3_client", lambda: fake_s3)
    monkeypatch.setattr(explain_api, "get_dynamodb_resource", lambda: fake_ddb)

    opt_allowed = explain_api.handler(
        _http_v2_post(
            "/v1/explain",
            "",
            method="OPTIONS",
            headers={"Origin": "https://zameentime.amplify.app"},
        )
    )
    assert opt_allowed["statusCode"] == 204
    assert opt_allowed["headers"]["Access-Control-Allow-Origin"] == "https://zameentime.amplify.app"
    assert opt_allowed["headers"]["Vary"] == "Origin"
    assert opt_allowed["headers"]["X-Content-Type-Options"] == "nosniff"
    assert opt_allowed["headers"]["Access-Control-Allow-Methods"] == "GET, POST, OPTIONS"
    assert opt_allowed["headers"]["Access-Control-Allow-Headers"] == "Content-Type"

    opt_evil = explain_api.handler(
        _http_v2_post(
            "/v1/explain",
            "",
            method="OPTIONS",
            headers={"Origin": "https://evil.example.com"},
        )
    )
    assert opt_evil["statusCode"] == 204
    assert "Access-Control-Allow-Origin" not in opt_evil["headers"]
    assert opt_evil["headers"]["Vary"] == "Origin"

    get_resp = explain_api.handler(_http_v2_post("/v1/explain", "", method="GET"))
    assert get_resp["statusCode"] == 405
    assert json.loads(get_resp["body"])["error"] == "METHOD_NOT_ALLOWED"
    assert get_resp["headers"]["X-Content-Type-Options"] == "nosniff"
    assert get_resp["headers"]["Cache-Control"] == "no-store"

    # Invalid language (must not echo raw XSS input)
    bad_lang = explain_api.handler(
        _http_v2_post(
            "/v1/explain",
            {"lat": 12.9369, "lon": 77.6685, "lang": "<script>alert(1)</script>"},
            headers={"Origin": "https://zameentime.amplify.app"},
        )
    )
    assert bad_lang["statusCode"] == 400
    assert json.loads(bad_lang["body"])["error"] == "INVALID_LANGUAGE"
    assert "<script>" not in bad_lang["body"]
    assert "alert(1)" not in bad_lang["body"]
    assert bad_lang["headers"]["Access-Control-Allow-Origin"] == "https://zameentime.amplify.app"
    assert bad_lang["headers"]["X-Content-Type-Options"] == "nosniff"
    assert bad_lang["headers"]["Cache-Control"] == "no-store"

    # Invalid city XSS payload
    bad_city = explain_api.handler(
        _http_v2_post(
            "/v1/explain",
            {"lat": 12.9369, "lon": 77.6685, "city": "<script>alert(1)</script>"},
            headers={"Origin": "https://evil.example.com"},
        )
    )
    assert bad_city["statusCode"] == 400
    assert json.loads(bad_city["body"])["error"] == "UNSUPPORTED_CITY"
    assert "<script>" not in bad_city["body"]
    assert "alert(1)" not in bad_city["body"]
    assert "Access-Control-Allow-Origin" not in bad_city["headers"]

    # Out of bounds & invalid coordinates (including XSS payloads)
    for payload in (
        {"lat": 12.50, "lon": 77.66, "lang": "en"},
        {"lat": 13.30, "lon": 77.66, "lang": "hi"},
        {"lat": 12.95, "lon": 78.20},
        {"lat": "nan", "lon": 77.66},
        {"lat": "<script>alert(1)</script>", "lon": 77.66},
        {"lat": 12.95, "lon": "<script>alert(1)</script>"},
        {"lon": 77.66},
    ):
        oob = explain_api.handler(_http_v2_post("/v1/explain", payload))
        assert oob["statusCode"] == 400
        assert "<script>" not in oob["body"]
        assert oob["headers"]["X-Content-Type-Options"] == "nosniff"
        assert oob["headers"]["Cache-Control"] == "no-store"
        body = json.loads(oob["body"])
        assert body["error"] == "OUT_OF_BOUNDS"
        assert body["bounds"]["min_lon"] == BENGALURU_BBOX[0]

    # Malformed JSON
    bad_json = explain_api.handler(_http_v2_post("/v1/explain", "{bad-json"))
    assert bad_json["statusCode"] == 400
    assert json.loads(bad_json["body"])["error"] == "INVALID_REQUEST"
    assert bad_json["headers"]["X-Content-Type-Options"] == "nosniff"
    assert bad_json["headers"]["Cache-Control"] == "no-store"


def test_explain_en_and_hi_bedrock_polly_and_s3_memoization_cache(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cog_path, (b_r, b_c) = _build_test_cog(tmp_path / "master_atlas.tif")
    run_id = "bengaluru-20261219-103424"
    # Simulate least-privilege S3 (no s3:ListBucket) where missing keys raise 403 AccessDenied.
    fake_s3 = _FakeS3Client(region="us-west-2", missing_as_403=True)
    fake_ddb = _FakeDynamoResource()
    _seed_run(fake_ddb, fake_s3, run_id=run_id)

    en_json = json.dumps(
        {
            "headline": "High Seasonal Water Expansion Near Hotspot-09",
            "summary": (
                "Monsoon water frequency is 25.0% (7/28 passes, 95% Wilson CI 12.7-43.4%) "
                "versus 0.0% dry baseline, yielding a +25.0% seasonal delta. "
                "Floating water hyacinth can mask open water in Sentinel-2 optical imagery."
            ),
            "key_drivers": [
                "Monsoon 25.0% (7/28 passes) vs 0.0% dry baseline",
                "60m neighborhood mean monsoon frequency is 25.0%",
                "Nearest hotspot-09 lies 0.17 km away (6.96 ha)",
            ],
            "recommendation": (
                "Inspect stormwater inflows around hotspot-09 for seasonal stagnation."
            ),
            "spoken_script": (
                "This 20 meter Bengaluru pixel shows 25 percent monsoon water detection across "
                "7 out of 28 clear passes, compared with zero detection in the dry season. "
                "Nearby hotspot 09 sits 0.17 kilometers away, so field verification is advised."
            ),
        }
    )
    hi_json = json.dumps(
        {
            "headline": "हॉटस्पॉट-09 के पास उच्च मौसमी जल विस्तार",
            "summary": (
                "मानसून में जल आवृत्ति 25.0% (7/28 पास, 95% Wilson CI 12.7-43.4%) और शुष्क मौसम में 0.0% है, "
                "जिससे +25.0% का मौसमी अंतर दिखता है। घनी जलकुंभी ऑप्टिकल सैटेलाइट दृश्यता को ढक सकती है।"
            ),
            "key_drivers": [
                "मानसून आवृत्ति 25.0% बनाम शुष्क आधार 0.0%",
                "60 मीटर पड़ोस औसत मानसून आवृत्ति 25.0%",
                "निकटतम hotspot-09 केवल 0.17 किमी दूर (6.96 हेक्टेयर)",
            ],
            "recommendation": "मानसून पूर्व जल निकासी और hotspot-09 के प्रवाह मार्ग का स्थलीय निरीक्षण करें।",
            "spoken_script": (
                "इस बीस मीटर पिक्सल में मानसून के 28 में से 7 साफ सैटेलाइट पास में 25 प्रतिशत जलभराव मिला है, "
                "जबकि शुष्क मौसम में शून्य प्रतिशत रहा। निकटतम हॉटस्पॉट 0.17 किलोमीटर दूर है, "
                "इसलिए नाले की सफाई की जांच की सलाह दी जाती है।"
            ),
        },
        ensure_ascii=False,
    )
    fake_bedrock = _FakeBedrockClient(
        {
            "en": f"```json\n{en_json}\n```",
            "hi": hi_json,
        }
    )
    fake_polly = _FakePollyClient()

    monkeypatch.setattr(explain_api, "get_s3_client", lambda: fake_s3)
    monkeypatch.setattr(explain_api, "get_dynamodb_resource", lambda: fake_ddb)
    monkeypatch.setattr(explain_api, "get_bedrock_client", lambda: fake_bedrock)
    monkeypatch.setattr(explain_api, "get_polly_client", lambda: fake_polly)

    real_open = rasterio.open

    def spy_open(uri: Any, *args: Any, **kwargs: Any) -> Any:
        expected = f"/vsis3/test-atlas-bucket/runs/{run_id}/master_atlas.tif"
        return real_open(str(cog_path) if uri == expected else uri, *args, **kwargs)

    monkeypatch.setattr(_query_core.rasterio, "open", spy_open)

    lat, lon = CALIBRATION_POINTS["bellandur_lake"]
    # 1. English MISS -> Bedrock Converse + Polly Kajal en-IN + S3 writes
    # Also include spoofed client hydrology numbers to confirm server-side grounding ignores them.
    resp_en_miss = explain_api.handler(
        _http_v2_post(
            "/v1/explain",
            {
                "lat": lat,
                "lon": lon,
                "city": "bengaluru",
                "lang": "en",
                "include_audio": True,
                "monsoon_freq": 0.99,
                "risk_class": "LOW_SIGNAL_DRY",
            },
            b64=True,
        )
    )
    assert resp_en_miss["statusCode"] == 200
    assert resp_en_miss["headers"]["Access-Control-Allow-Methods"] == "GET, POST, OPTIONS"
    body_en = json.loads(resp_en_miss["body"])

    assert body_en["city"] == "bengaluru"
    assert body_en["active_run_id"] == run_id
    assert body_en["lang"] == "en"
    assert body_en["pixel_row"] == b_r
    assert body_en["pixel_col"] == b_c
    assert body_en["risk_class"] == "HIGH_SEASONAL_EXPANSION"
    assert body_en["confidence_tier"] == "HIGH"
    assert body_en["brief"]["headline"] == "High Seasonal Water Expansion Near Hotspot-09"
    assert len(body_en["brief"]["key_drivers"]) == 3
    assert body_en["audio_expires_in"] == 3600
    assert body_en["voice"] == {"id": "Kajal", "engine": "neural", "language_code": "en-IN"}
    assert body_en["telemetry"]["cache_hit"] is False
    assert body_en["telemetry"]["model_id"] == "us.amazon.nova-lite-v1:0"
    assert body_en["telemetry"]["bedrock_ms"] >= 0.0
    assert body_en["telemetry"]["polly_ms"] >= 0.0
    assert body_en["telemetry"]["total_ms"] >= 0.0

    # Verify Bedrock received grounded COG telemetry (not spoofed 0.99)
    assert len(fake_bedrock.calls) == 1
    br_call = fake_bedrock.calls[0]
    assert br_call["modelId"] == "us.amazon.nova-lite-v1:0"
    assert br_call["inferenceConfig"] == {"temperature": 0.2, "maxTokens": 450}
    br_payload = json.loads(br_call["messages"][0]["content"][0]["text"])
    assert br_payload["target_language"] == "en"
    assert br_payload["trend_code"] == "OPTICAL_MASKED_VARIABLE"
    assert br_payload["telemetry"]["location"]["label"] == "Bellandur Lake"
    assert "coordinates" not in br_payload["telemetry"]
    assert "pixel_row" not in json.dumps(br_payload["telemetry"])
    assert br_payload["telemetry"]["monsoon"]["frequency_pct"] == 25.0
    assert br_payload["telemetry"]["monsoon"]["water_passes"] == 7
    assert br_payload["telemetry"]["monsoon"]["valid_passes"] == 28
    assert br_payload["telemetry"]["classification"]["risk_class"] == "HIGH_SEASONAL_EXPANSION"

    # Verify Polly Kajal Neural en-IN invocation & S3 artifact uploads
    assert len(fake_polly.calls) == 1
    assert fake_polly.calls[0] == {
        "Text": body_en["brief"]["spoken_script"],
        "OutputFormat": "mp3",
        "VoiceId": "Kajal",
        "Engine": "neural",
        "LanguageCode": "en-IN",
    }

    blk_r, blk_c = b_r // 3, b_c // 3
    en_json_key = f"runs/{run_id}/briefs/v2_b{blk_r}_{blk_c}_en.json"
    en_mp3_key = f"runs/{run_id}/briefs/v2_b{blk_r}_{blk_c}_en.mp3"
    assert ("test-atlas-bucket", en_json_key) in fake_s3.objects
    assert ("test-atlas-bucket", en_mp3_key) in fake_s3.objects
    assert fake_s3.object_meta[("test-atlas-bucket", en_mp3_key)] == {
        "ContentType": "audio/mpeg",
        "CacheControl": "public, max-age=86400",
    }
    assert fake_s3.object_meta[("test-atlas-bucket", en_json_key)]["ContentType"] == (
        "application/json"
    )

    parsed_url = urlparse(body_en["audio_url"])
    qs = parse_qs(parsed_url.query)
    assert parsed_url.scheme == "https"
    assert parsed_url.netloc == "test-atlas-bucket.s3.us-west-2.amazonaws.com"
    assert parsed_url.path == f"/{en_mp3_key}"
    assert qs["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
    assert qs["X-Amz-Expires"] == ["3600"]

    # 2. English CACHE HIT -> 0 Bedrock calls, 0 Polly calls, fresh presigned URL
    resp_en_hit = explain_api.handler(
        _http_v2_post("/v1/explain", {"lat": lat, "lon": lon, "lang": "en"})
    )
    assert resp_en_hit["statusCode"] == 200
    body_en_hit = json.loads(resp_en_hit["body"])
    assert body_en_hit["telemetry"]["cache_hit"] is True
    assert body_en_hit["telemetry"]["bedrock_ms"] == 0.0
    assert body_en_hit["telemetry"]["polly_ms"] == 0.0
    assert body_en_hit["brief"] == body_en["brief"]
    assert len(fake_bedrock.calls) == 1
    assert len(fake_polly.calls) == 1

    # 3. Hindi MISS -> Bedrock HI + Polly Kajal hi-IN + separate S3 key suffix _hi
    resp_hi = explain_api.handler(
        _http_v2_post("/v1/explain", {"lat": lat, "lon": lon, "lang": "hi"})
    )
    assert resp_hi["statusCode"] == 200
    body_hi = json.loads(resp_hi["body"])
    assert body_hi["lang"] == "hi"
    assert body_hi["voice"] == {"id": "Kajal", "engine": "neural", "language_code": "hi-IN"}
    assert body_hi["telemetry"]["cache_hit"] is False
    assert "हॉटस्पॉट-09" in body_hi["brief"]["headline"]
    assert len(fake_bedrock.calls) == 2
    assert len(fake_polly.calls) == 2
    assert fake_polly.calls[1]["LanguageCode"] == "hi-IN"
    assert fake_polly.calls[1]["VoiceId"] == "Kajal"
    assert fake_polly.calls[1]["Engine"] == "neural"
    assert (
        "test-atlas-bucket",
        f"runs/{run_id}/briefs/v2_b{blk_r}_{blk_c}_hi.json",
    ) in fake_s3.objects
    assert (
        "test-atlas-bucket",
        f"runs/{run_id}/briefs/v2_b{blk_r}_{blk_c}_hi.mp3",
    ) in fake_s3.objects


def test_explain_60m_block_memoization_shares_cache_across_adjacent_pixels(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cog_path, (b_r, b_c) = _build_test_cog(tmp_path / "master_atlas.tif")
    assert (b_r, b_c) == (688, 488)
    run_id = "bengaluru-20261219-block60m"
    fake_s3 = _FakeS3Client(region="us-west-2", missing_as_403=True)
    fake_ddb = _FakeDynamoResource()
    _seed_run(fake_ddb, fake_s3, run_id=run_id)

    en_json = json.dumps(
        {
            "headline": "Shared 60m Block Brief Near Hotspot-09",
            "summary": "Monsoon water frequency is 25.0% across 7/28 passes.",
            "key_drivers": ["Monsoon 25.0% vs Dry 0.0%", "60m neighborhood 25.0%"],
            "recommendation": "Inspect stormwater drain capacity before monsoon.",
            "spoken_script": (
                "Monsoon water reached twenty five percent across twenty eight passes."
            ),
        }
    )
    fake_bedrock = _FakeBedrockClient({"en": en_json})
    fake_polly = _FakePollyClient()

    monkeypatch.setattr(explain_api, "get_s3_client", lambda: fake_s3)
    monkeypatch.setattr(explain_api, "get_dynamodb_resource", lambda: fake_ddb)
    monkeypatch.setattr(explain_api, "get_bedrock_client", lambda: fake_bedrock)
    monkeypatch.setattr(explain_api, "get_polly_client", lambda: fake_polly)

    real_open = rasterio.open
    monkeypatch.setattr(
        _query_core.rasterio,
        "open",
        lambda uri, *a, **kw: real_open(
            str(cog_path) if str(uri).startswith("/vsis3/") else uri, *a, **kw
        ),
    )

    lat1, lon1 = BENGALURU_GRID.rowcol_to_latlon(688, 488)
    r1 = explain_api.handler(
        _http_v2_post("/v1/explain", {"lat": lat1, "lon": lon1, "lang": "en"})
    )
    assert r1["statusCode"] == 200
    b1 = json.loads(r1["body"])
    assert b1["pixel_row"] == 688
    assert b1["pixel_col"] == 488
    assert b1["telemetry"]["cache_hit"] is False
    assert ("test-atlas-bucket", f"runs/{run_id}/briefs/v2_b229_162_en.json") in fake_s3.objects
    assert ("test-atlas-bucket", f"runs/{run_id}/briefs/v2_b229_162_en.mp3") in fake_s3.objects

    # Adjacent 20m pixel (689, 487) lies in the same 3x3 block (229, 162) -> cache HIT
    lat2, lon2 = BENGALURU_GRID.rowcol_to_latlon(689, 487)
    r2 = explain_api.handler(
        _http_v2_post("/v1/explain", {"lat": lat2, "lon": lon2, "lang": "en"})
    )
    assert r2["statusCode"] == 200
    b2 = json.loads(r2["body"])
    assert b2["pixel_row"] == 689
    assert b2["pixel_col"] == 487
    assert b2["telemetry"]["cache_hit"] is True
    assert len(fake_bedrock.calls) == 1
    assert len(fake_polly.calls) == 1


def test_explain_include_audio_false_and_malformed_bedrock_json(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cog_path, (u_r, u_c) = _build_test_cog(tmp_path / "master_atlas.tif")
    run_id = "bengaluru-run-audio-toggle"
    fake_s3 = _FakeS3Client()
    fake_ddb = _FakeDynamoResource()
    _seed_run(fake_ddb, fake_s3, run_id=run_id)

    valid_en = json.dumps(
        {
            "headline": "Dry Land Baseline Observed at Coordinate",
            "summary": "Monsoon water frequency is 0.0% across 10 valid passes.",
            "key_drivers": ["0/10 monsoon passes", "0/10 dry passes"],
            "recommendation": "Maintain routine stormwater channel maintenance.",
            "spoken_script": (
                "This pixel recorded zero surface water across ten monsoon passes "
                "and ten dry passes, indicating consistent dry urban terrain."
            ),
        }
    )
    fake_bedrock = _FakeBedrockClient({"en": valid_en})
    fake_polly = _FakePollyClient()

    monkeypatch.setattr(explain_api, "get_s3_client", lambda: fake_s3)
    monkeypatch.setattr(explain_api, "get_dynamodb_resource", lambda: fake_ddb)
    monkeypatch.setattr(explain_api, "get_bedrock_client", lambda: fake_bedrock)
    monkeypatch.setattr(explain_api, "get_polly_client", lambda: fake_polly)

    real_open = rasterio.open
    monkeypatch.setattr(
        _query_core.rasterio,
        "open",
        lambda uri, *a, **kw: real_open(
            str(cog_path) if str(uri).startswith("/vsis3/") else uri, *a, **kw
        ),
    )

    u_lat, u_lon = CALIBRATION_POINTS["ulsoor_lake"]
    # include_audio=False -> calls Bedrock only, skips Polly, returns audio_url=None
    r1 = explain_api.handler(
        _http_v2_post("/v1/explain", {"lat": u_lat, "lon": u_lon, "include_audio": False})
    )
    assert r1["statusCode"] == 200
    b1 = json.loads(r1["body"])
    assert b1["audio_url"] is None
    assert b1["telemetry"]["cache_hit"] is False
    assert b1["telemetry"]["polly_ms"] == 0.0
    assert len(fake_bedrock.calls) == 1
    assert len(fake_polly.calls) == 0

    # Second include_audio=False -> cache hit (0 Bedrock, 0 Polly)
    r2 = explain_api.handler(
        _http_v2_post("/v1/explain", {"lat": u_lat, "lon": u_lon, "include_audio": False})
    )
    assert r2["statusCode"] == 200
    assert json.loads(r2["body"])["telemetry"]["cache_hit"] is True
    assert len(fake_bedrock.calls) == 1
    assert len(fake_polly.calls) == 0

    # Malformed Bedrock JSON -> structured error
    with pytest.raises(explain_api.InvalidBriefOutputError):
        explain_api.parse_brief_json("not valid json")
    with pytest.raises(explain_api.InvalidBriefOutputError):
        explain_api.parse_brief_json('{"headline": "only headline"}')

    # Handler surfaces InvalidBriefOutputError cleanly as HTTP 502 on cache miss
    ec_lat, ec_lon = CALIBRATION_POINTS["ecospace_orr"]
    fake_bedrock.responses_by_lang["en"] = "```json\n{bad json\n```"
    r_err = explain_api.handler(
        _http_v2_post("/v1/explain", {"lat": ec_lat, "lon": ec_lon})
    )
    assert r_err["statusCode"] == 502
    assert json.loads(r_err["body"])["error"] == "INVALID_BRIEF_OUTPUT"
    assert (u_r, u_c) != BENGALURU_GRID.latlon_to_rowcol(ec_lat, ec_lon)


def test_sam_template_explain_iam_and_serve_isolation() -> None:
    root = Path(__file__).resolve().parent.parent
    dockerfile_text = (root / "backend" / "Dockerfile").read_text(encoding="utf-8")
    template_text = (root / "template.yaml").read_text(encoding="utf-8")

    # Dockerfile build-time gate imports explain_api with zero new pip/dnf dependencies
    assert "backend.lambdas.explain_api" in dockerfile_text
    assert "BedrockModelId:" in template_text
    assert "Default: us.amazon.nova-lite-v1:0" in template_text

    # AtlasHttpApi allows POST
    http_api_match = re.search(
        r"(?ms)^  AtlasHttpApi:\n(.*?)^  ExplainFunction:\n", template_text
    )
    assert http_api_match is not None
    http_api_block = http_api_match.group(1)
    assert "- POST" in http_api_block

    # ExplainFunction configuration and least-privilege IAM
    explain_match = re.search(
        r"(?ms)^  ExplainFunction:\n(.*?)^  ServeApiFunction:\n", template_text
    )
    assert explain_match is not None
    explain_block = explain_match.group(1)

    assert "PackageType: Image" in explain_block
    assert "MemorySize: 1024" in explain_block
    assert "Timeout: 30" in explain_block
    assert "Tracing: Active" in explain_block
    assert "backend.lambdas.explain_api.handler" in explain_block
    assert "BEDROCK_MODEL_ID: !Ref BedrockModelId" in explain_block
    assert "Path: /v1/explain" in explain_block
    assert "Method: POST" in explain_block

    assert "s3:GetObject" in explain_block
    assert "${AtlasBucket.Arn}/runs/*" in explain_block
    assert "s3:PutObject" in explain_block
    assert "${AtlasBucket.Arn}/runs/*/briefs/*" in explain_block
    assert "dynamodb:GetItem" in explain_block
    assert "bedrock:InvokeModel" in explain_block
    assert "arn:aws:bedrock:*::foundation-model/amazon.nova-*" in explain_block
    assert (
        "arn:aws:bedrock:${AWS::Region}:${AWS::AccountId}:inference-profile/us.amazon.nova-*"
        in explain_block
    )
    assert "polly:SynthesizeSpeech" in explain_block

    # Confirm ServeApiFunction remains strictly read-only with ZERO Bedrock/Polly/PutObject rights
    serve_match = re.search(
        r"(?ms)^  ServeApiFunction:\n(.*?)^Outputs:\n", template_text
    )
    assert serve_match is not None
    serve_block = serve_match.group(1)
    for forbidden in ("PutObject", "bedrock", "polly", "Bedrock", "Polly"):
        assert forbidden not in serve_block


def test_explain_deterministic_trend_classification() -> None:
    # Ulsoor Lake: 100%, 100%, 100%, 100% -> FLAT_PERMANENT
    ulsoor_code, ulsoor_rule = explain_api.classify_trend(
        {
            "monsoon_valid_count": 26,
            "monsoon_freq": 1.0,
            "yearly_monsoon": {
                "2023": {"water": 6, "valid": 6, "freq": 1.0},
                "2024": {"water": 7, "valid": 7, "freq": 1.0},
                "2025": {"water": 4, "valid": 4, "freq": 1.0},
                "2026": {"water": 9, "valid": 9, "freq": 1.0},
            },
        }
    )
    assert ulsoor_code == "FLAT_PERMANENT"
    assert "STRICTLY FORBIDDEN" in ulsoor_rule
    assert "increasing trend" in ulsoor_rule

    # Indiranagar: 0%, 20%, 0%, 0% (1/19 = 5.3%) -> ISOLATED_SPIKE_DRY
    indira_code, indira_rule = explain_api.classify_trend(
        {
            "monsoon_valid_count": 19,
            "monsoon_freq": 0.0526,
            "yearly_monsoon": {
                "2023": {"water": 0, "valid": 5, "freq": 0.0},
                "2024": {"water": 1, "valid": 5, "freq": 0.2},
                "2025": {"water": 0, "valid": 3, "freq": 0.0},
                "2026": {"water": 0, "valid": 6, "freq": 0.0},
            },
        }
    )
    assert indira_code == "ISOLATED_SPIKE_DRY"
    assert "STRICTLY FORBIDDEN" in indira_rule

    # Bellandur: 62.5%, 0%, 50%, 0% (28 valid passes) -> OPTICAL_MASKED_VARIABLE
    bellandur_code, bellandur_rule = explain_api.classify_trend(
        {
            "monsoon_valid_count": 28,
            "monsoon_freq": 0.25,
            "yearly_monsoon": {
                "2023": {"water": 5, "valid": 8, "freq": 0.625},
                "2024": {"water": 0, "valid": 7, "freq": 0.0},
                "2025": {"water": 2, "valid": 4, "freq": 0.5},
                "2026": {"water": 0, "valid": 9, "freq": 0.0},
            },
        }
    )
    assert bellandur_code == "OPTICAL_MASKED_VARIABLE"
    assert "hyacinth" in bellandur_rule.lower()
    assert "do NOT claim a steady linear increase" in bellandur_rule

    # Varthur: 14.3%, 12.5%, 40%, 60% -> UPWARD_SURGE (latest 2-yr avg exceeds first 2-yr by >=0.15)
    varthur_code, _ = explain_api.classify_trend(
        {
            "monsoon_valid_count": 30,
            "monsoon_freq": 0.3333,
            "yearly_monsoon": {
                "2023": {"water": 1, "valid": 7, "freq": 0.1429},
                "2024": {"water": 1, "valid": 8, "freq": 0.125},
                "2025": {"water": 2, "valid": 5, "freq": 0.4},
                "2026": {"water": 6, "valid": 10, "freq": 0.6},
            },
        }
    )
    assert varthur_code == "UPWARD_SURGE"

    # Drop back to 0% must NOT classify as UPWARD_SURGE even if averages differ by >=0.15
    rebound_code, _ = explain_api.classify_trend(
        {
            "monsoon_valid_count": 8,
            "monsoon_freq": 0.375,
            "yearly_monsoon": {
                "2023": {"water": 0, "valid": 2, "freq": 0.0},
                "2024": {"water": 0, "valid": 2, "freq": 0.0},
                "2025": {"water": 2, "valid": 2, "freq": 1.0},
                "2026": {"water": 0, "valid": 2, "freq": 0.0},
            },
        }
    )
    assert rebound_code == "SEASONAL_FLUCTUATION"

    # Consistently dry -> STABLE_DRY
    dry_code, _ = explain_api.classify_trend(
        {
            "monsoon_valid_count": 20,
            "monsoon_freq": 0.0,
            "yearly_monsoon": {
                "2023": {"water": 0, "valid": 5, "freq": 0.0},
                "2024": {"water": 0, "valid": 5, "freq": 0.0},
                "2025": {"water": 0, "valid": 5, "freq": 0.0},
                "2026": {"water": 0, "valid": 5, "freq": 0.0},
            },
        }
    )
    assert dry_code == "STABLE_DRY"


def test_explain_v2_cache_keys_rounded_hotspot_distance_and_hindi_normalization() -> None:
    json_key, mp3_key = explain_api.build_brief_cache_keys("run-xyz", 688, 488, "hi")
    assert json_key == "runs/run-xyz/briefs/v2_b229_162_hi.json"
    assert mp3_key == "runs/run-xyz/briefs/v2_b229_162_hi.mp3"

    # Nearest landmark within 1.5 km vs fallback > 1.5 km
    label_near, dist_near = explain_api.resolve_nearest_landmark(12.9482, 77.7418)
    assert label_near == "Varthur Lake"
    assert dist_near == 0.0
    label_far, dist_far = explain_api.resolve_nearest_landmark(13.005, 77.590)
    assert label_far == "Bengaluru 20m Plot"
    assert dist_far is None

    # Grounded telemetry rounds hotspot distance to 2 decimals (0.3775 -> 0.38)
    sample_pixel = {
        "city": "bengaluru",
        "lat": 12.9482,
        "lon": 77.7418,
        "pixel_lat": 12.9482,
        "pixel_lon": 77.7418,
        "monsoon_water_count": 10,
        "monsoon_valid_count": 30,
        "monsoon_freq": 0.3333,
        "monsoon_wilson_ci": [0.19, 0.51],
        "dry_water_count": 4,
        "dry_valid_count": 22,
        "dry_freq": 0.1818,
        "dry_wilson_ci": [0.07, 0.39],
        "seasonal_delta": 0.1515,
        "yearly_monsoon": {
            "2023": {"water": 1, "valid": 7, "freq": 0.1429},
            "2024": {"water": 1, "valid": 8, "freq": 0.125},
            "2025": {"water": 2, "valid": 5, "freq": 0.4},
            "2026": {"water": 6, "valid": 10, "freq": 0.6},
        },
        "neighborhood_60m_mean_monsoon_freq": 0.356,
        "confidence_tier": "HIGH",
        "risk_class": "MODERATE_SEASONAL_WATER",
        "nearest_hotspot": {
            "id": "hotspot-12",
            "distance_km": 0.3775,
            "area_hectares": 1.8,
        },
        "telemetry": {
            "active_run_id": "run-xyz",
            "pixel_row": 621,
            "pixel_col": 885,
        },
    }
    grounded = explain_api._build_grounded_telemetry(sample_pixel)
    assert grounded["nearest_hotspot"]["distance_km"] == 0.38
    assert grounded["nearest_hotspot"]["distance_km_label"] == "0.38 km"
    assert grounded["nearest_hotspot"]["within_1km"] is True
    assert "0.3775" not in json.dumps(grounded)
    assert grounded["location"]["label"] == "Varthur Lake"

    # Hindi invocation standardizes accidental "मॉनसून" -> "मानसून"
    fake_bedrock = _FakeBedrockClient(
        {
            "hi": json.dumps(
                {
                    "headline": "वर्तूर झील के पास मॉनसून जलभराव संकेत",
                    "summary": "सर्दियों में 18.2% और मॉनसून में 33.3% जल उपस्थिति दर्ज हुई।",
                    "key_drivers": ["मॉनसून औसत 33.3% बनाम शुष्क 18.2%"],
                    "recommendation": "मॉनसून से पहले नाले की डीसिल्टिंग जांच करें।",
                    "spoken_script": "वर्तूर झील क्षेत्र में मॉनसून जल संकेत 33 प्रतिशत रहा।",
                },
                ensure_ascii=False,
            )
        }
    )
    brief_hi, _ = explain_api._invoke_bedrock_brief(
        fake_bedrock, "us.amazon.nova-lite-v1:0", "hi", sample_pixel
    )
    serialized = json.dumps(brief_hi, ensure_ascii=False)
    assert "मॉनसून" not in serialized
    assert "मानसून" in brief_hi["headline"]
    assert "मानसून" in brief_hi["summary"]
    assert "मानसून" in brief_hi["key_drivers"][0]
    assert "मानसून" in brief_hi["recommendation"]
    assert "मानसून" in brief_hi["spoken_script"]
