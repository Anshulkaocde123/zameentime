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
    ALLOWED_ORIGINS,
    PRESIGNED_URL_TTL_SECONDS,
    QueryCoreError,
    build_cors_headers,
    clear_caches,
    extract_method_and_path,
    get_dynamodb_resource,
    get_region,
    get_s3_client,
    haversine_km,
    json_response,
    options_response,
    query_pixel_telemetry,
    validate_city,
    validate_coordinates,
)

__all__ = [
    "ALLOWED_ORIGINS",
    "DEFAULT_BEDROCK_MODEL_ID",
    "POLLY_ENGINE",
    "POLLY_OUTPUT_FORMAT",
    "POLLY_VOICE_ID",
    "SUPPORTED_LANGUAGES",
    "InvalidBriefOutputError",
    "build_brief_cache_keys",
    "classify_trend",
    "clear_caches",
    "get_bedrock_client",
    "get_dynamodb_resource",
    "get_polly_client",
    "get_s3_client",
    "handler",
    "parse_brief_json",
    "resolve_nearest_landmark",
]

SUPPORTED_LANGUAGES: frozenset[str] = frozenset({"en", "hi"})
DEFAULT_BEDROCK_MODEL_ID: str = "us.amazon.nova-lite-v1:0"
POLLY_VOICE_ID: str = "Kajal"
POLLY_ENGINE: str = "neural"
POLLY_OUTPUT_FORMAT: str = "mp3"
LANDMARK_MAX_DISTANCE_KM: float = 1.5

BENGALURU_LANDMARKS: tuple[tuple[str, float, float], ...] = (
    ("Bellandur Lake", 12.9369, 77.6685),
    ("Varthur Lake", 12.9482, 77.7418),
    ("Ulsoor Lake", 12.9818, 77.6203),
    ("Ecospace Outer Ring Road", 12.9279, 77.6810),
    ("Indiranagar", 12.9784, 77.6408),
    ("Whitefield", 12.9698, 77.7500),
    ("Marathahalli", 12.9591, 77.6974),
    ("Sarjapur Road", 12.9116, 77.6851),
    ("HSR Layout", 12.9116, 77.6389),
    ("Koramangala", 12.9352, 77.6245),
    ("Hebbal Lake", 13.0457, 77.5882),
    ("Nagawara Lake", 13.0445, 77.6064),
    ("Agara Lake", 12.9219, 77.6410),
    ("Kaikondrahalli Lake", 12.9163, 77.6741),
    ("KR Puram / Vengaiah Lake", 13.0110, 77.7010),
    ("Mahadevapura", 12.9918, 77.6873),
    ("CV Raman Nagar", 12.9855, 77.6639),
    ("Domlur", 12.9610, 77.6387),
    ("BTM Layout", 12.9166, 77.6101),
    ("Manyata Tech Park", 13.0458, 77.6204),
    ("Bagmane Tech Park", 12.9803, 77.6619),
    ("HAL Airport Road", 12.9585, 77.6630),
    ("Yemalur", 12.9462, 77.6836),
    ("Brookefield", 12.9655, 77.7176),
)

TREND_RULES: dict[str, str] = {
    "FLAT_PERMANENT": (
        "Flat permanent water across all 4 years (~100%). "
        "STRICTLY FORBIDDEN to claim an increasing trend, decreasing trend, or future increase."
    ),
    "STABLE_DRY": (
        "Consistently dry across all 4 years. "
        "STRICTLY FORBIDDEN to claim any increasing trend."
    ),
    "OPTICAL_MASKED_VARIABLE": (
        "Intermittent high-water years with zero-reading years; floating hyacinth or lake foam "
        "on urban lakes can mask open water in optical Sentinel-2 passes. "
        "Mention this optical caveat and do NOT claim a steady linear increase."
    ),
    "ISOLATED_SPIKE_DRY": (
        "Predominantly dry with a single isolated historical blip (not an upward trend). "
        "STRICTLY FORBIDDEN to claim an increasing trend or rising risk."
    ),
    "UPWARD_SURGE": (
        "Recent 2-year monsoon water average exceeds the initial 2-year average by >=15 "
        "percentage points without dropping back to 0%; you may describe an increasing recent "
        "monsoon water signal grounded strictly in the yearly counts."
    ),
    "DOWNWARD_SHIFT": (
        "Recent 2-year monsoon water average is at least 15 percentage points lower than the "
        "initial 2-year average. STRICTLY FORBIDDEN to claim an increasing trend."
    ),
    "SEASONAL_FLUCTUATION": (
        "Year-to-year seasonal fluctuation without a sustained upward surge. "
        "STRICTLY FORBIDDEN to claim an increasing trend or rising future risk."
    ),
    "INSUFFICIENT_DATA": (
        "Insufficient clear Sentinel-2 monsoon passes to establish a multi-year trend. "
        "STRICTLY FORBIDDEN to claim an increasing or decreasing trend."
    ),
}

_S3_MISSING_CODES: frozenset[str] = frozenset(
    {"NoSuchKey", "404", "NotFound", "AccessDenied", "403", "Forbidden"}
)
_REQUIRED_BRIEF_STR_FIELDS: tuple[str, ...] = (
    "headline",
    "summary",
    "recommendation",
    "spoken_script",
)

SYSTEM_PROMPT: str = (
    "You are a concise Indian urban hydrologist briefing a Bengaluru homeowner or BBMP ward "
    "officer on a single 20m Sentinel-2 plot.\n\n"
    "STRICT GROUNDING & ANTI-HALLUCINATION RULES:\n"
    "1. Cite ONLY verified values from the provided JSON telemetry: dry_baseline frequency_pct, "
    "monsoon frequency_pct, water/valid pass counts, 95% Wilson CI bounds, seasonal_delta_pct, "
    "2023-2026 yearly monsoon counts, neighborhood_60m_mean_monsoon_pct, nearest_hotspot "
    "(ID, distance_km rounded strictly to 2 decimal places like 0.38 km, area_hectares), "
    "risk_class, confidence_tier, location.label, and trend_analysis.\n"
    "2. LOCATION NAMING: Refer to the site using telemetry.location.label (and nearest_hotspot.id "
    "if within_1km is true). STRICTLY FORBID raw grid coordinates or indices such as "
    '"Pixel 460x335", "r688 c488", row/column numbers, or decimal lat/lon in headline or summary. '
    "NEVER invent unverified lake, ward, or road names or rainfall totals in mm.\n"
    "3. TREND RULE (CRITICAL): Strictly obey telemetry.trend_analysis.trend_code and "
    "telemetry.trend_analysis.trend_rule. You are STRICTLY FORBIDDEN to claim an increasing trend, "
    "rising trend, or future increase unless trend_code == \"UPWARD_SURGE\". When trend_code is "
    '"OPTICAL_MASKED_VARIABLE", mention that floating water hyacinth or lake foam on urban lakes '
    "can mask open water in optical Sentinel-2 passes and do NOT claim a steady linear increase.\n"
    "4. SUMMARY CONTENT: In 2-3 sentences, cite BOTH dry_baseline.frequency_pct (December "
    "dry-winter baseline) AND monsoon.frequency_pct (June-November monsoon behavior), plus 95% "
    "Wilson CI, the 2023-2026 trend obeying trend_rule, 60m neighborhood mean %, and nearest "
    "flood zone (explicitly cite nearest_hotspot.id and its 2-decimal distance_km_label whenever "
    "within_1km is true). Highlight low clear-pass count if confidence_tier is LOW or "
    "INSUFFICIENT_DATA.\n"
    "5. HEADLINE DIFFERENTIATION: <= 12 words. Always reflect both telemetry.location.label and "
    "the specific risk_class (e.g., permanent lake/buffer zone vs. high seasonal surge vs. "
    "consistently dry plot). NEVER reuse identical generic headlines across risk classes.\n"
    "6. LANGUAGE & PRACTICAL RECOMMENDATIONS:\n"
    '   - If target_language is "en": write crisp Indian English with a practical December action '
    "(check plinth height, basement drainage, and sump pumps before signing a lease/purchase; "
    "verify BBMP/NGT lake buffer clearance; or schedule dry-winter stormwater drain desilting).\n"
    '   - If target_language is "hi": write crisp, natural Devanagari Hindi suitable for Bengaluru '
    'homeowners and BBMP ward officers. Standardize spelling strictly to "मानसून" '
    '(NEVER write "मॉनसून"). Keep percentages, digits, and terms like Wilson CI clean. '
    'STRICTLY FORBID impractical recommendations like "हवाई सर्वेक्षण" (aerial surveys) or '
    '"उपग्रह प्रक्षेपण". Recommendations must be concrete December ground actions (जैसे '
    "प्लिंथ की ऊंचाई, बेसमेंट ड्रेनेज व संप पंप की जांच; BBMP/NGT झील बफर जोन की पुष्टि; या "
    "सर्दियों में स्टॉर्मवॉटर नाले की डीसिल्टिंग/सफाई).\n\n"
    "OUTPUT FORMAT (return ONLY valid JSON with these exact keys):\n"
    "{\n"
    '  "headline": "string, <= 12 words, differentiated by locality and risk_class",\n'
    '  "summary": "string, 2-3 sentences citing dry baseline %, monsoon %, CI, trend, 60m mean, '
    'and nearest flood zone",\n'
    '  "key_drivers": ["2-3 short data-grounded bullet strings"],\n'
    '  "recommendation": "string, 1 practical December inspection or civic action sentence",\n'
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


def _get_bedrock_model_id() -> str:
    return os.environ.get("BEDROCK_MODEL_ID", "").strip() or DEFAULT_BEDROCK_MODEL_ID


def resolve_nearest_landmark(
    lat: float,
    lon: float,
    *,
    max_distance_km: float = LANDMARK_MAX_DISTANCE_KM,
) -> tuple[str, float | None]:
    """Return nearest Bengaluru landmark within max_distance_km, else 'Bengaluru 20m Plot'."""
    best_name: str | None = None
    best_dist = float("inf")
    for name, lm_lat, lm_lon in BENGALURU_LANDMARKS:
        dist = haversine_km(lat, lon, lm_lat, lm_lon)
        if dist <= max_distance_km and dist < best_dist:
            best_dist = dist
            best_name = name
    if best_name is None:
        return "Bengaluru 20m Plot", None
    return best_name, round(best_dist, 2)


def classify_trend(pixel_data: dict[str, Any]) -> tuple[str, str]:
    """Classify 2023-2026 monsoon yearly_series into deterministic (trend_code, trend_rule)."""
    monsoon_valid = int(pixel_data.get("monsoon_valid_count") or 0)
    monsoon_freq = float(pixel_data.get("monsoon_freq") or 0.0)
    yearly = pixel_data.get("yearly_monsoon") or {}

    qualifying: list[tuple[str, float]] = []
    for year in ("2023", "2024", "2025", "2026"):
        entry = yearly.get(year)
        if not isinstance(entry, dict):
            continue
        valid = int(entry.get("valid") or 0)
        if valid < 2:
            continue
        if "water" in entry and entry["water"] is not None and valid > 0:
            freq = int(entry["water"]) / valid
        else:
            freq = float(entry.get("freq") or 0.0)
        qualifying.append((year, freq))

    if monsoon_valid < 2 or not qualifying:
        code = "INSUFFICIENT_DATA"
        return code, TREND_RULES[code]

    if all(freq >= 0.90 - 1e-9 for _, freq in qualifying):
        code = "FLAT_PERMANENT"
        return code, TREND_RULES[code]

    if all(freq <= 0.05 + 1e-9 for _, freq in qualifying) and monsoon_freq <= 0.05 + 1e-9:
        code = "STABLE_DRY"
        return code, TREND_RULES[code]

    if (
        monsoon_valid >= 10
        and any(freq == 0.0 for _, freq in qualifying)
        and any(freq >= 0.30 - 1e-9 for _, freq in qualifying)
    ):
        code = "OPTICAL_MASKED_VARIABLE"
        return code, TREND_RULES[code]

    moderate_years = [freq for _, freq in qualifying if freq > 0.05 + 1e-9]
    if (
        monsoon_freq <= 0.10 + 1e-9
        and len(moderate_years) <= 1
        and all(freq < 0.30 - 1e-9 for freq in moderate_years)
    ):
        code = "ISOLATED_SPIKE_DRY"
        return code, TREND_RULES[code]

    early = [freq for yr, freq in qualifying if yr in ("2023", "2024")]
    recent = [freq for yr, freq in qualifying if yr in ("2025", "2026")]
    if early and recent:
        early_avg = sum(early) / len(early)
        recent_avg = sum(recent) / len(recent)
        seen_positive = False
        dropped_to_zero = False
        for _, freq in qualifying:
            if freq > 0.0:
                seen_positive = True
            elif seen_positive and freq == 0.0:
                dropped_to_zero = True
                break

        delta = recent_avg - early_avg
        if delta >= 0.15 - 1e-9 and not dropped_to_zero:
            code = "UPWARD_SURGE"
            return code, TREND_RULES[code]
        if delta <= -0.15 + 1e-9:
            code = "DOWNWARD_SHIFT"
            return code, TREND_RULES[code]

    code = "SEASONAL_FLUCTUATION"
    return code, TREND_RULES[code]


def build_brief_cache_keys(
    active_run_id: str,
    row: int,
    col: int,
    lang: str,
) -> tuple[str, str]:
    """Return versioned v2 S3 cache keys (brief_json_key, audio_mp3_key) for 60m blocks."""
    block_row = row // 3
    block_col = col // 3
    prefix = f"runs/{active_run_id}/briefs/v2_b{block_row}_{block_col}_{lang}"
    return f"{prefix}.json", f"{prefix}.mp3"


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
            {"error": "INVALID_REQUEST", "message": "Invalid JSON request body."},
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
    city = validate_city(body.get("city"))

    raw_lang = body.get("lang")
    if raw_lang is None or (isinstance(raw_lang, str) and not raw_lang.strip()):
        lang = "en"
    elif (
        not isinstance(raw_lang, str)
        or raw_lang.strip().lower() not in SUPPORTED_LANGUAGES
    ):
        raise QueryCoreError(
            400,
            {
                "error": "INVALID_LANGUAGE",
                "message": "Unsupported language parameter. Allowed: en, hi.",
                "supported_languages": sorted(SUPPORTED_LANGUAGES),
            },
        )
    else:
        lang = raw_lang.strip().lower()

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


def _normalize_hindi_brief(brief: dict[str, Any]) -> dict[str, Any]:
    """Standardize Hindi monsoon spelling strictly to 'मानसून'."""
    normalized = dict(brief)
    for field in _REQUIRED_BRIEF_STR_FIELDS:
        normalized[field] = str(normalized[field]).replace("मॉनसून", "मानसून")
    normalized["key_drivers"] = [
        str(item).replace("मॉनसून", "मानसून") for item in brief["key_drivers"]
    ]
    return normalized


def _build_grounded_telemetry(pixel_data: dict[str, Any]) -> dict[str, Any]:
    tel = pixel_data["telemetry"]
    m_ci = pixel_data["monsoon_wilson_ci"]
    d_ci = pixel_data["dry_wilson_ci"]
    location_label, landmark_dist_km = resolve_nearest_landmark(
        float(pixel_data["lat"]),
        float(pixel_data["lon"]),
    )
    trend_code, trend_rule = classify_trend(pixel_data)

    raw_hs = pixel_data.get("nearest_hotspot")
    grounded_hs: dict[str, Any] | None = None
    if isinstance(raw_hs, dict):
        raw_dist = raw_hs.get("distance_km")
        dist_2dp = round(float(raw_dist), 2) if raw_dist is not None else None
        grounded_hs = {
            **raw_hs,
            "distance_km": dist_2dp,
            "distance_km_label": f"{dist_2dp:.2f} km" if dist_2dp is not None else None,
            "within_1km": bool(dist_2dp is not None and dist_2dp <= 1.0),
        }

    return {
        "city": pixel_data["city"],
        "active_run_id": tel["active_run_id"],
        "location": {
            "label": location_label,
            "nearest_landmark_name": location_label if landmark_dist_km is not None else None,
            "nearest_landmark_distance_km": landmark_dist_km,
        },
        "classification": {
            "risk_class": pixel_data["risk_class"],
            "confidence_tier": pixel_data["confidence_tier"],
        },
        "trend_analysis": {
            "trend_code": trend_code,
            "trend_rule": trend_rule,
            "allow_increasing_language": trend_code == "UPWARD_SURGE",
            "optical_hyacinth_caveat": trend_code == "OPTICAL_MASKED_VARIABLE",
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
        "nearest_hotspot": grounded_hs,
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
    grounded_telemetry = _build_grounded_telemetry(pixel_data)
    trend_info = grounded_telemetry["trend_analysis"]
    user_payload = {
        "target_language": lang,
        "trend_code": trend_info["trend_code"],
        "trend_rule": trend_info["trend_rule"],
        "telemetry": grounded_telemetry,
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
    if lang == "hi":
        brief = _normalize_hindi_brief(brief)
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


def _handle_explain(
    event: dict[str, Any],
    t_start: float,
    cors_headers: dict[str, str],
) -> dict[str, Any]:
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

    brief_key, audio_key = build_brief_cache_keys(active_run_id, row, col, lang)

    cached_doc, cached_brief = _read_cached_brief(s3, bucket, brief_key)
    audio_exists = _s3_object_exists(s3, bucket, audio_key) if include_audio else True

    if cached_brief is not None and audio_exists:
        brief = _normalize_hindi_brief(cached_brief) if lang == "hi" else cached_brief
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
            brief = _normalize_hindi_brief(cached_brief) if lang == "hi" else cached_brief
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
            trend_code, _ = classify_trend(pixel_data)
            location_label, _ = resolve_nearest_landmark(
                float(pixel_data["lat"]),
                float(pixel_data["lon"]),
            )
            cache_payload = {
                "city": city,
                "active_run_id": active_run_id,
                "lang": lang,
                "block_row": block_row,
                "block_col": block_col,
                "pixel_row": row,
                "pixel_col": col,
                "location_label": location_label,
                "trend_code": trend_code,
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
    return json_response(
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
        cors_headers,
    )


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """API Gateway HTTP API v2 handler for POST /v1/explain (AI Hydrologist & Polly)."""
    t_start = time.perf_counter()
    safe_event = event or {}
    cors_headers = build_cors_headers(
        safe_event, allow_methods="GET, POST, OPTIONS"
    )
    method, path = extract_method_and_path(safe_event)

    if method == "OPTIONS":
        return options_response(cors_headers)

    if method != "POST":
        return json_response(
            405,
            {"error": "METHOD_NOT_ALLOWED", "message": "HTTP method is not allowed."},
            cors_headers,
        )

    if path != "/v1/explain":
        return json_response(
            404,
            {"error": "NOT_FOUND", "message": "Requested endpoint was not found."},
            cors_headers,
        )

    try:
        return _handle_explain(safe_event, t_start, cors_headers)
    except QueryCoreError as exc:
        return json_response(exc.status_code, exc.payload, cors_headers)
    except InvalidBriefOutputError:
        return json_response(
            502,
            {
                "error": "INVALID_BRIEF_OUTPUT",
                "message": "AI brief generator returned an invalid response.",
            },
            cors_headers,
        )
