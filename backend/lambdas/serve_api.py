from __future__ import annotations

import os
import time
from typing import Any
from urllib.parse import parse_qs

import rasterio

from backend.core.config import CALIBRATION_POINTS
from backend.lambdas._aws import require_env
from backend.lambdas._query_core import (
    HYDROLOGICAL_YEARS,
    MVCC_TTL_SECONDS,
    OVERLAY_NAMES,
    PRESIGNED_URL_TTL_SECONDS,
    SUPPORTED_CITIES,
    QueryCoreError,
    classify_confidence_tier,
    classify_risk,
    clear_caches,
    ddb_get_item,
    extract_method_and_path,
    get_active_snapshot,
    get_dynamodb_resource,
    get_hotspots,
    get_region,
    get_s3_client,
    haversine_km,
    json_response,
    load_full_summary,
    options_response,
    query_pixel_telemetry,
    validate_coordinates,
)

__all__ = [
    "CORS_HEADERS",
    "DEFAULT_CONCURRENCY",
    "HYDROLOGICAL_YEARS",
    "MVCC_TTL_SECONDS",
    "OVERLAY_NAMES",
    "OVERLAY_PRESIGNED_URL_TTL_SECONDS",
    "PRESIGNED_URL_TTL_SECONDS",
    "SUPPORTED_CITIES",
    "classify_confidence_tier",
    "classify_risk",
    "clear_caches",
    "get_dynamodb_resource",
    "get_s3_client",
    "handler",
    "haversine_km",
    "rasterio",
]

DEFAULT_CONCURRENCY: int = 50
OVERLAY_PRESIGNED_URL_TTL_SECONDS: int = 21600

CORS_HEADERS: dict[str, str] = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}


def _json_response(status_code: int, payload: Any) -> dict[str, Any]:
    return json_response(status_code, payload, CORS_HEADERS)


def _extract_query_params(event: dict[str, Any]) -> dict[str, str]:
    qsp = event.get("queryStringParameters")
    if isinstance(qsp, dict):
        return {str(k): str(v) for k, v in qsp.items() if v is not None}

    raw_qs = event.get("rawQueryString")
    if isinstance(raw_qs, str) and raw_qs:
        parsed = parse_qs(raw_qs, keep_blank_values=False)
        return {k: vals[0] for k, vals in parsed.items() if vals}
    return {}


def _handle_health(city: str) -> dict[str, Any]:
    table_name = require_env("ATLAS_TABLE")
    active_item, _ = get_active_snapshot(
        city, table_name, ddb_resource=get_dynamodb_resource()
    )
    active_run_id = active_item.get("active_run_id") if active_item else None
    return _json_response(
        200,
        {
            "status": "ok",
            "region": get_region(),
            "active_run_id": active_run_id,
            "city": city,
        },
    )


def _handle_atlas(city: str, t_start: float) -> dict[str, Any]:
    bucket = require_env("ATLAS_BUCKET")
    table_name = require_env("ATLAS_TABLE")
    s3 = get_s3_client()
    ddb = get_dynamodb_resource()

    active_item, _ = get_active_snapshot(city, table_name, ddb_resource=ddb)
    if active_item is None or not active_item.get("active_run_id"):
        return _json_response(404, {"error": "NO_ACTIVE_RUN", "city": city})

    active_run_id = str(active_item["active_run_id"])
    summary = load_full_summary(bucket, active_run_id, active_item, s3_client=s3)
    hotspots = get_hotspots(
        city, active_run_id, bucket, table_name, s3_client=s3, ddb_resource=ddb
    )

    overlay_keys = summary.get("overlay_keys")
    if not isinstance(overlay_keys, dict):
        overlay_keys = {}

    overlay_urls: dict[str, str] = {}
    for name in OVERLAY_NAMES:
        key = str(overlay_keys.get(name) or f"runs/{active_run_id}/overlays/{name}.png")
        overlay_urls[name] = s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": bucket, "Key": key},
            ExpiresIn=OVERLAY_PRESIGNED_URL_TTL_SECONDS,
        )

    raw_calibration = summary.get("calibration_validation")
    cal_map = raw_calibration if isinstance(raw_calibration, dict) else {}
    calibration_points: dict[str, dict[str, Any]] = {}
    for name, (pt_lat, pt_lon) in CALIBRATION_POINTS.items():
        base = {"lat": pt_lat, "lon": pt_lon}
        if isinstance(cal_map.get(name), dict):
            calibration_points[name] = {**cal_map[name], **base}
        else:
            calibration_points[name] = base

    overlay_corners = active_item.get("overlay_corners") or summary.get("overlay_corners")
    updated_at = active_item.get("updated_at") or summary.get("generated_at")
    serve_ms = round((time.perf_counter() - t_start) * 1000.0, 2)

    return _json_response(
        200,
        {
            "city": city,
            "active_run_id": active_run_id,
            "updated_at": updated_at,
            "overlay_corners": overlay_corners,
            "overlay_urls": overlay_urls,
            "overlay_expires_in": OVERLAY_PRESIGNED_URL_TTL_SECONDS,
            "summary": summary,
            "hotspots": hotspots,
            "calibration_points": calibration_points,
            "serve_ms": serve_ms,
        },
    )


def _handle_query(city: str, params: dict[str, str], t_start: float) -> dict[str, Any]:
    try:
        lat, lon, _, _ = validate_coordinates(
            params.get("lat"),
            params.get("lon"),
            missing_message="Query parameters 'lat' and 'lon' are required.",
        )
        payload = query_pixel_telemetry(
            city,
            lat,
            lon,
            s3_client=get_s3_client(),
            ddb_resource=get_dynamodb_resource(),
            t_start=t_start,
        )
    except QueryCoreError as exc:
        return _json_response(exc.status_code, exc.payload)

    return _json_response(200, payload)


def _int_stat(source: dict[str, Any], key: str, default: int = 0) -> int:
    val = source.get(key)
    if val is None or isinstance(val, bool):
        return default
    return int(val)


def _float_stat(source: dict[str, Any], key: str, default: float = 0.0) -> float:
    val = source.get(key)
    if val is None or isinstance(val, bool):
        return default
    return float(val)


def _handle_runs(city: str, t_start: float) -> dict[str, Any]:
    bucket = require_env("ATLAS_BUCKET")
    table_name = require_env("ATLAS_TABLE")
    s3 = get_s3_client()
    ddb = get_dynamodb_resource()

    active_item, _ = get_active_snapshot(city, table_name, ddb_resource=ddb)
    if active_item is None or not active_item.get("active_run_id"):
        return _json_response(404, {"error": "NO_ACTIVE_RUN", "city": city})

    active_run_id = str(active_item["active_run_id"])
    meta = ddb_get_item(table_name, f"RUN#{active_run_id}", "META", ddb_resource=ddb)
    summary = load_full_summary(bucket, active_run_id, active_item, s3_client=s3)

    if meta is None and not summary:
        return _json_response(404, {"error": "RUN_NOT_FOUND", "run_id": active_run_id})

    meta_payload = (
        meta
        if meta is not None
        else {
            "PK": f"RUN#{active_run_id}",
            "SK": "META",
            "run_id": active_run_id,
            "city": city,
            "status": "COMPLETED",
            **summary,
        }
    )
    stats_src = {**summary, **meta_payload}

    raw_concurrency = (
        stats_src.get("concurrency")
        or stats_src.get("max_concurrency")
        or os.environ.get("MAX_CONCURRENCY")
    )
    concurrency = (
        int(raw_concurrency)
        if raw_concurrency is not None and str(raw_concurrency).strip()
        else DEFAULT_CONCURRENCY
    )

    telemetry = {
        "planned": _int_stat(stats_src, "planned"),
        "processed": _int_stat(stats_src, "processed"),
        "skipped_cloudy": _int_stat(stats_src, "skipped_cloudy"),
        "failed": _int_stat(stats_src, "failed"),
        "bands_saved_by_scl_pushdown": _int_stat(stats_src, "bands_saved_by_scl_pushdown"),
        "archive_gb_scanned": _float_stat(stats_src, "archive_gb_scanned"),
        "total_worker_seconds": _float_stat(stats_src, "total_worker_seconds"),
        "mean_worker_ms": _float_stat(stats_src, "mean_worker_ms"),
        "concurrency": concurrency,
    }

    serve_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
    return _json_response(
        200,
        {
            "city": city,
            "active_run_id": active_run_id,
            "run_id": active_run_id,
            "meta": meta_payload,
            "telemetry": telemetry,
            "serve_ms": serve_ms,
        },
    )


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """API Gateway HTTP API v2 router for the ZameenTime Water Atlas Serve Plane."""
    t_start = time.perf_counter()
    safe_event = event or {}
    method, path = extract_method_and_path(safe_event)

    if method == "OPTIONS":
        return options_response(CORS_HEADERS)

    if method != "GET":
        return _json_response(405, {"error": "METHOD_NOT_ALLOWED", "method": method})

    params = _extract_query_params(safe_event)
    city = str(params.get("city") or "bengaluru").strip().lower()
    if city not in SUPPORTED_CITIES:
        return _json_response(
            400,
            {
                "error": "UNSUPPORTED_CITY",
                "city": city,
                "supported_cities": sorted(SUPPORTED_CITIES),
            },
        )

    if path == "/v1/health":
        return _handle_health(city)
    if path == "/v1/atlas":
        return _handle_atlas(city, t_start)
    if path == "/v1/query":
        return _handle_query(city, params, t_start)
    if path == "/v1/runs":
        return _handle_runs(city, t_start)

    return _json_response(404, {"error": "NOT_FOUND", "path": path})
