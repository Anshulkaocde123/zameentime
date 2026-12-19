from __future__ import annotations

import base64
import json
import os
import re
import time
from functools import lru_cache
from typing import Any

import boto3
from botocore.exceptions import ClientError

from backend.lambdas._aws import require_env, utc_now_iso
from backend.lambdas._query_core import (
    PRESIGNED_URL_TTL_SECONDS,
    SUPPORTED_CITIES,
    QueryCoreError,
    clear_caches,
    extract_method_and_path,
    get_dynamodb_resource,
    get_region,
    get_s3_client,
    json_response,
    options_response,
    query_pixel_telemetry,
    validate_coordinates,
)

__all__ = [
    "CORS_HEADERS",
    "DEFAULT_BEDROCK_MODEL_ID",
    "POLLY_ENGINE",
    "POLLY_OUTPUT_FORMAT",
    "POLLY_VOICE_ID",
    "SUPPORTED_LANGUAGES",
    "InvalidBriefOutputError",
    "clear_caches",
    "get_bedrock_client",
    "get_dynamodb_resource",
    "get_polly_client",
    "get_s3_client",
    "handler",
    "parse_brief_json",
]

SUPPORTED_LANGUAGES: frozenset[str] = frozenset({"en", "hi"})
DEFAULT_BEDROCK_MODEL_ID: str = "us.amazon.nova-lite-v1:0"
POLLY_VOICE_ID: str = "Kajal"
POLLY_ENGINE: str = "neural"
POLLY_OUTPUT_FORMAT: str = "mp3"

_S3_MISSING_CODES: frozenset[str] = frozenset(
    {"NoSuchKey", "404", "NotFound", "AccessDenied", "403", "Forbidden"}
)
_REQUIRED_BRIEF_STR_FIELDS: tuple[str, ...] = (
    "headline",
    "summary",
    "recommendation",
    "spoken_script",
)

CORS_HEADERS: dict[str, str] = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}

SYSTEM_PROMPT: str = (
    "You are a concise Indian urban hydrologist briefing a municipal planner or resident "
    "on a single 20m Sentinel-2 pixel.\n\n"
    "STRICT GROUNDING RULES:\n"
    "1. Cite ONLY verified values from the provided JSON telemetry: monsoon/dry frequency, "
    "water and valid pass counts, 95% Wilson CI bounds, seasonal delta, 2023-2026 yearly "
    "monsoon trend, 60m neighborhood mean monsoon frequency, nearest hotspot "
    "ID/distance/area, risk_class, and confidence_tier.\n"
    "2. NEVER invent place names (no guessed lake, ward, or road names), rainfall totals "
    "in mm, or unverified local causes. Refer only to coordinates, pixel row/col, or "
    "the hotspot ID if present.\n"
    "3. Explicitly note Sentinel-2 optical limitations when relevant: dense water "
    "hyacinth or floating vegetation can mask open water in optical bands (e.g., low "
    "dry-season detection or sharp year-to-year swings), and highlight low clear-pass "
    "count whenever confidence_tier is LOW or INSUFFICIENT_DATA.\n"
    "4. Language rule:\n"
    '   - If target_language is "hi", write headline, summary, key_drivers, '
    "recommendation, and spoken_script in natural, clear Hindi (Devanagari script), "
    "keeping digits, percentages, and technical terms like MNDWI or Wilson CI clean "
    "and readable.\n"
    '   - If target_language is "en", write in concise, clear Indian English.\n\n'
    "OUTPUT FORMAT (return ONLY valid JSON with these exact keys):\n"
    "{\n"
    '  "headline": "string, <= 12 words",\n'
    '  "summary": "string, 2-3 sentences grounded strictly in the telemetry including '
    'CI, yearly trend, 60m neighborhood, and nearest hotspot",\n'
    '  "key_drivers": ["2-3 short data-grounded bullet strings"],\n'
    '  "recommendation": "string, 1 concrete municipal inspection or planning sentence",\n'
    '  "spoken_script": "string, 35-55 words of natural spoken prose for voice synthesis '
    "with NO markdown, NO bullet symbols, NO brackets, NO parentheses, and NO slashes "
    '(say X out of Y instead of X/Y)"\n'
    "}"
)


class InvalidBriefOutputError(RuntimeError):
    """Raised when Bedrock Converse returns malformed or incomplete brief JSON."""


@lru_cache(maxsize=1)
def get_bedrock_client() -> Any:
    """Return cached boto3 Bedrock Runtime client in the active AWS region."""
    return boto3.client("bedrock-runtime", region_name=get_region())


@lru_cache(maxsize=1)
def get_polly_client() -> Any:
    """Return cached boto3 Amazon Polly client in the active AWS region."""
    return boto3.client("polly", region_name=get_region())


def _json_response(status_code: int, payload: Any) -> dict[str, Any]:
    return json_response(status_code, payload, CORS_HEADERS)


def _get_bedrock_model_id() -> str:
    return os.environ.get("BEDROCK_MODEL_ID", "").strip() or DEFAULT_BEDROCK_MODEL_ID


def _parse_json_body(event: dict[str, Any]) -> dict[str, Any]:
    raw_body = event.get("body")
    if raw_body is None or raw_body == "":
        raise QueryCoreError(
            400,
            {"error": "INVALID_REQUEST", "message": "JSON request body is required."},
        )

    if isinstance(raw_body, dict):
        return raw_body

    if not isinstance(raw_body, str):
        raise QueryCoreError(
            400,
            {"error": "INVALID_REQUEST", "message": "Request body must be JSON."},
        )

    text = raw_body
    if event.get("isBase64Encoded"):
        try:
            text = base64.b64decode(raw_body).decode("utf-8")
        except Exception as exc:
            raise QueryCoreError(
                400,
                {"error": "INVALID_REQUEST", "message": "Invalid base64 request body."},
            ) from exc

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise QueryCoreError(
            400,
            {"error": "INVALID_REQUEST", "message": f"Invalid JSON body: {exc.msg}"},
        ) from exc

    if not isinstance(parsed, dict):
        raise QueryCoreError(
            400,
            {"error": "INVALID_REQUEST", "message": "JSON body must be an object."},
        )
    return parsed


def _validate_request(
    body: dict[str, Any],
) -> tuple[str, float, float, str, bool]:
    city = str(body.get("city") or "bengaluru").strip().lower()
    if city not in SUPPORTED_CITIES:
        raise QueryCoreError(
            400,
            {
                "error": "UNSUPPORTED_CITY",
                "city": city,
                "supported_cities": sorted(SUPPORTED_CITIES),
            },
        )

    raw_lang = body.get("lang")
    if raw_lang is None or (isinstance(raw_lang, str) and not raw_lang.strip()):
        lang = "en"
    elif not isinstance(raw_lang, str):
        raise QueryCoreError(
            400,
            {
                "error": "INVALID_LANGUAGE",
                "message": "Field 'lang' must be 'en' or 'hi'.",
                "supported_languages": sorted(SUPPORTED_LANGUAGES),
            },
        )
    else:
        lang = raw_lang.strip().lower()
        if lang not in SUPPORTED_LANGUAGES:
            raise QueryCoreError(
                400,
                {
                    "error": "INVALID_LANGUAGE",
                    "message": f"Unsupported language '{lang}'. Supported: en, hi.",
                    "supported_languages": sorted(SUPPORTED_LANGUAGES),
                },
            )

    raw_audio = body.get("include_audio")
    if raw_audio is None:
        include_audio = True
    elif isinstance(raw_audio, bool):
        include_audio = raw_audio
    elif isinstance(raw_audio, str) and raw_audio.strip().lower() in {"true", "false"}:
        include_audio = raw_audio.strip().lower() == "true"
    else:
        raise QueryCoreError(
            400,
            {
                "error": "INVALID_REQUEST",
                "message": "Field 'include_audio' must be a boolean.",
            },
        )

    lat, lon, _, _ = validate_coordinates(
        body.get("lat"),
        body.get("lon"),
        missing_message="Request body fields 'lat' and 'lon' are required.",
    )
    return city, lat, lon, lang, include_audio


def parse_brief_json(raw_text: str) -> dict[str, Any]:
    """Parse and validate strict brief JSON from Bedrock Converse text output."""
    cleaned = raw_text.strip()
    if not cleaned:
        raise InvalidBriefOutputError("Bedrock Converse returned empty output.")

    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*\n?", "", cleaned)
        cleaned = re.sub(r"\n?```\s*$", "", cleaned).strip()

    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise InvalidBriefOutputError(
            f"Bedrock output is not valid JSON: {exc.msg}"
        ) from exc

    if not isinstance(parsed, dict):
        raise InvalidBriefOutputError("Bedrock brief JSON must be an object.")

    brief: dict[str, Any] = {}
    for field in _REQUIRED_BRIEF_STR_FIELDS:
        val = parsed.get(field)
        if not isinstance(val, str) or not val.strip():
            raise InvalidBriefOutputError(
                f"Bedrock brief JSON missing non-empty string field '{field}'."
            )
        brief[field] = val.strip()

    drivers = parsed.get("key_drivers")
    if not isinstance(drivers, list) or not drivers:
        raise InvalidBriefOutputError(
            "Bedrock brief JSON field 'key_drivers' must be a non-empty array of strings."
        )
    cleaned_drivers: list[str] = []
    for item in drivers:
        if not isinstance(item, str) or not item.strip():
            raise InvalidBriefOutputError(
                "Bedrock brief JSON field 'key_drivers' must contain only non-empty strings."
            )
        cleaned_drivers.append(item.strip())
    brief["key_drivers"] = cleaned_drivers
    return brief


def _build_grounded_telemetry(pixel_data: dict[str, Any]) -> dict[str, Any]:
    tel = pixel_data["telemetry"]
    m_ci = pixel_data["monsoon_wilson_ci"]
    d_ci = pixel_data["dry_wilson_ci"]
    return {
        "city": pixel_data["city"],
        "active_run_id": tel["active_run_id"],
        "coordinates": {
            "queried_lat": pixel_data["lat"],
            "queried_lon": pixel_data["lon"],
            "snapped_pixel_lat": pixel_data["pixel_lat"],
            "snapped_pixel_lon": pixel_data["pixel_lon"],
            "pixel_row": tel["pixel_row"],
            "pixel_col": tel["pixel_col"],
        },
        "classification": {
            "risk_class": pixel_data["risk_class"],
            "confidence_tier": pixel_data["confidence_tier"],
        },
        "monsoon": {
            "water_passes": pixel_data["monsoon_water_count"],
            "valid_passes": pixel_data["monsoon_valid_count"],
            "frequency": pixel_data["monsoon_freq"],
            "frequency_pct": round(float(pixel_data["monsoon_freq"]) * 100.0, 1),
            "wilson_95_ci": m_ci,
            "wilson_95_ci_pct": [
                round(float(m_ci[0]) * 100.0, 1),
                round(float(m_ci[1]) * 100.0, 1),
            ],
        },
        "dry_baseline": {
            "water_passes": pixel_data["dry_water_count"],
            "valid_passes": pixel_data["dry_valid_count"],
            "frequency": pixel_data["dry_freq"],
            "frequency_pct": round(float(pixel_data["dry_freq"]) * 100.0, 1),
            "wilson_95_ci": d_ci,
            "wilson_95_ci_pct": [
                round(float(d_ci[0]) * 100.0, 1),
                round(float(d_ci[1]) * 100.0, 1),
            ],
        },
        "seasonal_delta": pixel_data["seasonal_delta"],
        "seasonal_delta_pct": round(float(pixel_data["seasonal_delta"]) * 100.0, 1),
        "neighborhood_60m_mean_monsoon_freq": pixel_data[
            "neighborhood_60m_mean_monsoon_freq"
        ],
        "neighborhood_60m_mean_monsoon_pct": round(
            float(pixel_data["neighborhood_60m_mean_monsoon_freq"]) * 100.0, 1
        ),
        "yearly_monsoon_2023_2026": pixel_data["yearly_monsoon"],
        "nearest_hotspot": pixel_data["nearest_hotspot"],
    }


def _is_s3_missing(exc: ClientError) -> bool:
    code = str(exc.response.get("Error", {}).get("Code", ""))
    http_status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    return code in _S3_MISSING_CODES or http_status in (403, 404)


def _read_cached_brief(
    s3: Any,
    bucket: str,
    brief_key: str,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    try:
        resp = s3.get_object(Bucket=bucket, Key=brief_key)
    except ClientError as exc:
        if _is_s3_missing(exc):
            return None, None
        raise
    except (KeyError, FileNotFoundError):
        return None, None

    try:
        raw_doc = json.loads(resp["Body"].read().decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None, None

    if not isinstance(raw_doc, dict):
        return None, None

    brief_candidate = raw_doc.get("brief") if isinstance(raw_doc.get("brief"), dict) else raw_doc
    try:
        validated = parse_brief_json(json.dumps(brief_candidate, ensure_ascii=False))
    except InvalidBriefOutputError:
        return None, None
    return raw_doc, validated


def _s3_object_exists(s3: Any, bucket: str, key: str) -> bool:
    try:
        s3.head_object(Bucket=bucket, Key=key)
        return True
    except ClientError as exc:
        if _is_s3_missing(exc):
            return False
        raise
    except (KeyError, FileNotFoundError):
        return False


def _presign_audio_url(s3: Any, bucket: str, audio_key: str) -> str:
    return str(
        s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": bucket, "Key": audio_key},
            ExpiresIn=PRESIGNED_URL_TTL_SECONDS,
        )
    )


def _invoke_bedrock_brief(
    bedrock: Any,
    model_id: str,
    lang: str,
    pixel_data: dict[str, Any],
) -> tuple[dict[str, Any], float]:
    user_payload = {
        "target_language": lang,
        "telemetry": _build_grounded_telemetry(pixel_data),
    }
    t_br = time.perf_counter()
    resp = bedrock.converse(
        modelId=model_id,
        system=[{"text": SYSTEM_PROMPT}],
        messages=[
            {
                "role": "user",
                "content": [{"text": json.dumps(user_payload, ensure_ascii=False)}],
            }
        ],
        inferenceConfig={"temperature": 0.2, "maxTokens": 450},
    )
    bedrock_ms = round((time.perf_counter() - t_br) * 1000.0, 2)

    content_blocks = resp.get("output", {}).get("message", {}).get("content", [])
    text_parts = [
        block["text"]
        for block in content_blocks
        if isinstance(block, dict) and isinstance(block.get("text"), str)
    ]
    brief = parse_brief_json("\n".join(text_parts))
    return brief, bedrock_ms


def _synthesize_polly_mp3(
    polly: Any,
    spoken_script: str,
    language_code: str,
) -> tuple[bytes, float]:
    t_polly = time.perf_counter()
    resp = polly.synthesize_speech(
        Text=spoken_script,
        OutputFormat=POLLY_OUTPUT_FORMAT,
        VoiceId=POLLY_VOICE_ID,
        Engine=POLLY_ENGINE,
        LanguageCode=language_code,
    )
    stream = resp.get("AudioStream")
    audio_bytes = stream.read() if hasattr(stream, "read") else bytes(stream or b"")
    if hasattr(stream, "close"):
        stream.close()
    polly_ms = round((time.perf_counter() - t_polly) * 1000.0, 2)
    return audio_bytes, polly_ms


def _handle_explain(event: dict[str, Any], t_start: float) -> dict[str, Any]:
    body = _parse_json_body(event)
    city, lat, lon, lang, include_audio = _validate_request(body)

    bucket = require_env("ATLAS_BUCKET")
    s3 = get_s3_client()
    ddb = get_dynamodb_resource()

    pixel_data = query_pixel_telemetry(
        city,
        lat,
        lon,
        s3_client=s3,
        ddb_resource=ddb,
        t_start=t_start,
    )

    active_run_id = str(pixel_data["telemetry"]["active_run_id"])
    row = int(pixel_data["telemetry"]["pixel_row"])
    col = int(pixel_data["telemetry"]["pixel_col"])
    block_row = row // 3
    block_col = col // 3
    risk_class = str(pixel_data["risk_class"])
    confidence_tier = str(pixel_data["confidence_tier"])
    language_code = "hi-IN" if lang == "hi" else "en-IN"
    model_id = _get_bedrock_model_id()

    brief_key = f"runs/{active_run_id}/briefs/b{block_row}_{block_col}_{lang}.json"
    audio_key = f"runs/{active_run_id}/briefs/b{block_row}_{block_col}_{lang}.mp3"

    cached_doc, cached_brief = _read_cached_brief(s3, bucket, brief_key)
    audio_exists = _s3_object_exists(s3, bucket, audio_key) if include_audio else True

    if cached_brief is not None and audio_exists:
        brief = cached_brief
        bedrock_ms = 0.0
        polly_ms = 0.0
        cache_hit = True
        effective_model_id = str(
            (cached_doc or {}).get("model_id") or model_id
        )
        audio_url = _presign_audio_url(s3, bucket, audio_key) if include_audio else None
    else:
        cache_hit = False
        effective_model_id = model_id
        if cached_brief is None:
            brief, bedrock_ms = _invoke_bedrock_brief(
                get_bedrock_client(), model_id, lang, pixel_data
            )
        else:
            brief = cached_brief
            bedrock_ms = 0.0
            effective_model_id = str((cached_doc or {}).get("model_id") or model_id)

        if include_audio:
            audio_bytes, polly_ms = _synthesize_polly_mp3(
                get_polly_client(), brief["spoken_script"], language_code
            )
            s3.put_object(
                Bucket=bucket,
                Key=audio_key,
                Body=audio_bytes,
                ContentType="audio/mpeg",
                CacheControl="public, max-age=86400",
            )
            audio_url = _presign_audio_url(s3, bucket, audio_key)
        else:
            polly_ms = 0.0
            audio_url = None

        if cached_brief is None:
            cache_payload = {
                "city": city,
                "active_run_id": active_run_id,
                "lang": lang,
                "block_row": block_row,
                "block_col": block_col,
                "pixel_row": row,
                "pixel_col": col,
                "risk_class": risk_class,
                "confidence_tier": confidence_tier,
                "model_id": effective_model_id,
                "generated_at": utc_now_iso(),
                "brief": brief,
            }
            s3.put_object(
                Bucket=bucket,
                Key=brief_key,
                Body=json.dumps(
                    cache_payload, ensure_ascii=False, separators=(",", ":")
                ).encode("utf-8"),
                ContentType="application/json",
            )

    total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
    return _json_response(
        200,
        {
            "city": city,
            "active_run_id": active_run_id,
            "lang": lang,
            "lat": lat,
            "lon": lon,
            "pixel_row": row,
            "pixel_col": col,
            "risk_class": risk_class,
            "confidence_tier": confidence_tier,
            "brief": brief,
            "audio_url": audio_url,
            "audio_expires_in": PRESIGNED_URL_TTL_SECONDS,
            "voice": {
                "id": POLLY_VOICE_ID,
                "engine": POLLY_ENGINE,
                "language_code": language_code,
            },
            "telemetry": {
                "total_ms": total_ms,
                "bedrock_ms": bedrock_ms,
                "polly_ms": polly_ms,
                "cache_hit": cache_hit,
                "model_id": effective_model_id,
            },
        },
    )


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """API Gateway HTTP API v2 handler for POST /v1/explain (AI Hydrologist & Polly)."""
    t_start = time.perf_counter()
    safe_event = event or {}
    method, path = extract_method_and_path(safe_event)

    if method == "OPTIONS":
        return options_response(CORS_HEADERS)

    if method != "POST":
        return _json_response(405, {"error": "METHOD_NOT_ALLOWED", "method": method})

    if path != "/v1/explain":
        return _json_response(404, {"error": "NOT_FOUND", "path": path})

    try:
        return _handle_explain(safe_event, t_start)
    except QueryCoreError as exc:
        return _json_response(exc.status_code, exc.payload)
    except InvalidBriefOutputError as exc:
        return _json_response(
            502,
            {"error": "INVALID_BRIEF_OUTPUT", "message": str(exc)},
        )
