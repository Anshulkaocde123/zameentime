from __future__ import annotations

import json
import math
import os
import threading
import time
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from typing import Any
from urllib.parse import parse_qs

import boto3
import numpy as np
import rasterio
from botocore.config import Config
from botocore.exceptions import ClientError
from rasterio.session import AWSSession
from rasterio.warp import transform_bounds
from rasterio.windows import Window

from backend.core.config import BENGALURU_BBOX, CALIBRATION_POINTS
from backend.core.grid import BENGALURU_GRID
from backend.core.physics import wilson_interval
from backend.lambdas._aws import require_env

SUPPORTED_CITIES: frozenset[str] = frozenset({"bengaluru"})
HYDROLOGICAL_YEARS: tuple[int, ...] = (2023, 2024, 2025, 2026)
OVERLAY_NAMES: tuple[str, ...] = (
    "seasonal_expansion",
    "permanent_water",
    "insufficient_data",
    "rgb_dry_best",
    "rgb_monsoon_best",
)

MVCC_TTL_SECONDS: float = 30.0
PRESIGNED_URL_TTL_SECONDS: int = 3600
DEFAULT_CONCURRENCY: int = 50
_EARTH_RADIUS_KM: float = 6371.0

CORS_HEADERS: dict[str, str] = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}


@dataclass(slots=True)
class _CacheEntry:
    fetched_at: float
    value: Any


_CACHE_LOCK = threading.Lock()
_ACTIVE_CACHE: dict[str, _CacheEntry] = {}
_HOTSPOTS_CACHE: dict[tuple[str, str], _CacheEntry] = {}
_DATASET_CACHE: dict[tuple[str, str], Any] = {}


def _get_region() -> str:
    return (
        os.environ.get("AWS_REGION")
        or os.environ.get("AWS_DEFAULT_REGION")
        or "us-west-2"
    )


@lru_cache(maxsize=1)
def get_s3_client() -> Any:
    """Return cached regional S3 client configured for SigV4 virtual-hosted presigned URLs."""
    return boto3.client(
        "s3",
        region_name=_get_region(),
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "virtual"},
        ),
    )


@lru_cache(maxsize=1)
def get_dynamodb_resource() -> Any:
    """Return cached boto3 DynamoDB resource using Lambda IAM credentials."""
    return boto3.resource("dynamodb", region_name=_get_region())


def clear_caches() -> None:
    """Clear MVCC metadata caches and close any cached rasterio dataset handles."""
    with _CACHE_LOCK:
        _ACTIVE_CACHE.clear()
        _HOTSPOTS_CACHE.clear()
        for ds in _DATASET_CACHE.values():
            try:
                if not ds.closed:
                    ds.close()
            except Exception:
                pass
        _DATASET_CACHE.clear()


def _from_dynamodb(value: Any) -> Any:
    """Recursively convert DynamoDB Decimal numbers back to native Python int/float."""
    if isinstance(value, Decimal):
        if not value.is_finite():
            return 0.0
        exp = value.as_tuple().exponent
        if isinstance(exp, int) and exp >= 0:
            return int(value)
        return float(value)
    if isinstance(value, dict):
        return {str(k): _from_dynamodb(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_from_dynamodb(v) for v in value]
    return value


def _json_response(status_code: int, payload: Any) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": {
            "Content-Type": "application/json",
            **CORS_HEADERS,
        },
        "body": json.dumps(payload, separators=(",", ":")),
    }


def _options_response() -> dict[str, Any]:
    return {
        "statusCode": 204,
        "headers": dict(CORS_HEADERS),
        "body": "",
    }


def _extract_method_and_path(event: dict[str, Any]) -> tuple[str, str]:
    request_ctx = event.get("requestContext") or {}
    http_ctx = request_ctx.get("http") or {}
    method = str(
        http_ctx.get("method") or event.get("httpMethod") or "GET"
    ).strip().upper()

    raw_path = str(
        event.get("rawPath") or http_ctx.get("path") or event.get("path") or "/"
    ).strip()
    stage = str(request_ctx.get("stage") or "").strip()
    if stage and stage != "$default" and raw_path.startswith(f"/{stage}/"):
        raw_path = raw_path[len(stage) + 1 :]

    normalized_path = raw_path.rstrip("/") or "/"
    return method, normalized_path


def _extract_query_params(event: dict[str, Any]) -> dict[str, str]:
    qsp = event.get("queryStringParameters")
    if isinstance(qsp, dict):
        return {str(k): str(v) for k, v in qsp.items() if v is not None}

    raw_qs = event.get("rawQueryString")
    if isinstance(raw_qs, str) and raw_qs:
        parsed = parse_qs(raw_qs, keep_blank_values=False)
        return {k: vals[0] for k, vals in parsed.items() if vals}
    return {}


def _grid_bounds_payload() -> dict[str, Any]:
    wgs84_bounds = transform_bounds(
        BENGALURU_GRID.crs, "EPSG:4326", *BENGALURU_GRID.bounds_utm
    )
    return {
        "min_lon": BENGALURU_BBOX[0],
        "min_lat": BENGALURU_BBOX[1],
        "max_lon": BENGALURU_BBOX[2],
        "max_lat": BENGALURU_BBOX[3],
        "grid_wgs84": {
            "min_lon": round(float(wgs84_bounds[0]), 6),
            "min_lat": round(float(wgs84_bounds[1]), 6),
            "max_lon": round(float(wgs84_bounds[2]), 6),
            "max_lat": round(float(wgs84_bounds[3]), 6),
        },
    }


def _ddb_get_item(table_name: str, pk: str, sk: str) -> dict[str, Any] | None:
    table = get_dynamodb_resource().Table(table_name)
    resp = table.get_item(Key={"PK": pk, "SK": sk})
    item = resp.get("Item")
    if not item:
        return None
    return _from_dynamodb(item)


def _get_active_snapshot(
    city: str,
    table_name: str,
) -> tuple[dict[str, Any] | None, bool]:
    """Return ``(active_item, mvcc_cache_hit)`` with a 30s module-level TTL."""
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _ACTIVE_CACHE.get(city)
        if entry is not None and (now - entry.fetched_at) < MVCC_TTL_SECONDS:
            return entry.value, True

    item = _ddb_get_item(table_name, f"CITY#{city}", "ACTIVE")
    if item is not None:
        with _CACHE_LOCK:
            _ACTIVE_CACHE[city] = _CacheEntry(fetched_at=now, value=item)
    return item, False


def _read_s3_json_optional(bucket: str, key: str) -> Any | None:
    s3 = get_s3_client()
    try:
        resp = s3.get_object(Bucket=bucket, Key=key)
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("NoSuchKey", "404", "NotFound"):
            return None
        raise
    except (KeyError, FileNotFoundError):
        return None
    return json.loads(resp["Body"].read().decode("utf-8"))


def _get_hotspots(
    city: str,
    active_run_id: str,
    bucket: str,
    table_name: str,
) -> list[dict[str, Any]]:
    """Fetch hotspots for ``(city, active_run_id)`` using the 30s MVCC cache."""
    cache_key = (city, active_run_id)
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _HOTSPOTS_CACHE.get(cache_key)
        if entry is not None and (now - entry.fetched_at) < MVCC_TTL_SECONDS:
            return list(entry.value)

    hotspots_item = _ddb_get_item(table_name, f"CITY#{city}", "HOTSPOTS")
    hotspots: list[dict[str, Any]] | None = None
    if hotspots_item is not None and isinstance(hotspots_item.get("hotspots"), list):
        item_run_id = hotspots_item.get("run_id")
        if not item_run_id or item_run_id == active_run_id:
            hotspots = list(hotspots_item["hotspots"])

    if hotspots is None:
        s3_hotspots = _read_s3_json_optional(bucket, f"runs/{active_run_id}/hotspots.json")
        hotspots = list(s3_hotspots) if isinstance(s3_hotspots, list) else []

    with _CACHE_LOCK:
        stale_keys = [k for k in _HOTSPOTS_CACHE if k[0] == city and k != cache_key]
        for k in stale_keys:
            _HOTSPOTS_CACHE.pop(k, None)
        _HOTSPOTS_CACHE[cache_key] = _CacheEntry(fetched_at=now, value=hotspots)

    return list(hotspots)


def _resolve_master_cog_key(active_item: dict[str, Any], active_run_id: str) -> str:
    summary = active_item.get("summary")
    if isinstance(active_item.get("master_cog_key"), str) and active_item["master_cog_key"]:
        return str(active_item["master_cog_key"])
    if isinstance(summary, dict) and isinstance(summary.get("master_cog_key"), str):
        if summary["master_cog_key"]:
            return str(summary["master_cog_key"])
    s3_prefix = str(active_item.get("s3_prefix") or f"runs/{active_run_id}").strip("/")
    return f"{s3_prefix}/master_atlas.tif"


def _gdal_s3_env() -> rasterio.Env:
    """Create a private S3 GDAL environment backed by the Lambda IAM execution role."""
    return rasterio.Env(
        AWSSession(boto3.Session(), aws_unsigned=False),
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
        VSI_CACHE="TRUE",
        VSI_CACHE_SIZE="67108864",
    )


def _get_or_open_cog(bucket: str, master_cog_key: str) -> Any:
    """Return cached open rasterio dataset handle, switching automatically on key change."""
    cache_key = (bucket, master_cog_key)
    with _CACHE_LOCK:
        ds = _DATASET_CACHE.get(cache_key)
        if ds is not None and not ds.closed:
            return ds

        # Close stale dataset handles from previous active runs before opening the new snapshot.
        for old_key, old_ds in list(_DATASET_CACHE.items()):
            _DATASET_CACHE.pop(old_key, None)
            try:
                if not old_ds.closed:
                    old_ds.close()
            except Exception:
                pass

    vsis3_uri = f"/vsis3/{bucket}/{master_cog_key.lstrip('/')}"
    new_ds = rasterio.open(vsis3_uri)

    with _CACHE_LOCK:
        existing = _DATASET_CACHE.get(cache_key)
        if existing is not None and not existing.closed:
            new_ds.close()
            return existing
        _DATASET_CACHE[cache_key] = new_ds
        return new_ds


def _evict_cog(bucket: str, master_cog_key: str) -> None:
    cache_key = (bucket, master_cog_key)
    with _CACHE_LOCK:
        ds = _DATASET_CACHE.pop(cache_key, None)
    if ds is not None:
        try:
            if not ds.closed:
                ds.close()
        except Exception:
            pass


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle haversine distance in kilometers between two WGS84 points."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    return 2.0 * _EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


def classify_confidence_tier(monsoon_valid_count: int) -> str:
    """Classify observation density tier from valid monsoon pass count."""
    if monsoon_valid_count >= 15:
        return "HIGH"
    if monsoon_valid_count >= 5:
        return "MODERATE"
    if monsoon_valid_count >= 2:
        return "LOW"
    return "INSUFFICIENT_DATA"


def classify_risk(
    *,
    monsoon_valid_count: int,
    dry_valid_count: int,
    monsoon_freq: float,
    dry_freq: float,
    seasonal_delta: float,
) -> str:
    """Deterministic water-atlas risk classification across all 5 tiers."""
    if monsoon_valid_count < 2:
        return "INSUFFICIENT_DATA"
    if dry_valid_count >= 2 and round(dry_freq, 6) >= 0.5:
        return "PERMANENT_WATER"
    delta_cmp = round(seasonal_delta, 6)
    monsoon_cmp = round(monsoon_freq, 6)
    if delta_cmp >= 0.25:
        return "HIGH_SEASONAL_EXPANSION"
    if delta_cmp >= 0.10 or monsoon_cmp >= 0.15:
        return "MODERATE_SEASONAL_WATER"
    return "LOW_SIGNAL_DRY"


def _find_nearest_hotspot(
    lat: float,
    lon: float,
    hotspots: list[dict[str, Any]],
) -> dict[str, Any] | None:
    best: dict[str, Any] | None = None
    best_dist = math.inf
    for hs in hotspots:
        try:
            hs_lat = float(hs["centroid_lat"])
            hs_lon = float(hs["centroid_lon"])
        except (KeyError, TypeError, ValueError):
            continue
        dist = haversine_km(lat, lon, hs_lat, hs_lon)
        if dist < best_dist:
            best_dist = dist
            best = {**hs, "distance_km": round(dist, 4)}
    return best


def _load_full_summary(
    bucket: str,
    active_run_id: str,
    active_item: dict[str, Any],
) -> dict[str, Any]:
    embedded = active_item.get("summary")
    summary: dict[str, Any] = dict(embedded) if isinstance(embedded, dict) else {}
    needs_s3 = (
        not summary
        or "calibration_validation" not in summary
        or "overlay_keys" not in summary
    )
    if needs_s3:
        s3_summary = _read_s3_json_optional(bucket, f"runs/{active_run_id}/summary.json")
        if isinstance(s3_summary, dict):
            summary = {**s3_summary, **summary}
    return summary


def _handle_health(city: str) -> dict[str, Any]:
    table_name = require_env("ATLAS_TABLE")
    active_item, _ = _get_active_snapshot(city, table_name)
    active_run_id = active_item.get("active_run_id") if active_item else None
    return _json_response(
        200,
        {
            "status": "ok",
            "region": _get_region(),
            "active_run_id": active_run_id,
            "city": city,
        },
    )


def _handle_atlas(city: str, t_start: float) -> dict[str, Any]:
    bucket = require_env("ATLAS_BUCKET")
    table_name = require_env("ATLAS_TABLE")
    active_item, _ = _get_active_snapshot(city, table_name)
    if active_item is None or not active_item.get("active_run_id"):
        return _json_response(404, {"error": "NO_ACTIVE_RUN", "city": city})

    active_run_id = str(active_item["active_run_id"])
    summary = _load_full_summary(bucket, active_run_id, active_item)
    hotspots = _get_hotspots(city, active_run_id, bucket, table_name)

    overlay_keys = summary.get("overlay_keys")
    if not isinstance(overlay_keys, dict):
        overlay_keys = {}

    s3 = get_s3_client()
    overlay_urls: dict[str, str] = {}
    for name in OVERLAY_NAMES:
        key = str(overlay_keys.get(name) or f"runs/{active_run_id}/overlays/{name}.png")
        overlay_urls[name] = s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": bucket, "Key": key},
            ExpiresIn=PRESIGNED_URL_TTL_SECONDS,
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
            "overlay_expires_in": PRESIGNED_URL_TTL_SECONDS,
            "summary": summary,
            "hotspots": hotspots,
            "calibration_points": calibration_points,
            "serve_ms": serve_ms,
        },
    )


def _handle_query(city: str, params: dict[str, str], t_start: float) -> dict[str, Any]:
    bounds = _grid_bounds_payload()
    raw_lat = params.get("lat")
    raw_lon = params.get("lon")
    if raw_lat is None or raw_lon is None:
        return _json_response(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": "Query parameters 'lat' and 'lon' are required.",
                "bounds": bounds,
            },
        )

    try:
        lat = float(raw_lat)
        lon = float(raw_lon)
    except (TypeError, ValueError):
        return _json_response(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": "Query parameters 'lat' and 'lon' must be finite numbers.",
                "bounds": bounds,
            },
        )

    if (
        not math.isfinite(lat)
        or not math.isfinite(lon)
        or not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0)
    ):
        return _json_response(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": "Coordinates must be finite WGS84 lat/lon values.",
                "bounds": bounds,
            },
        )

    row, col = BENGALURU_GRID.latlon_to_rowcol(lat, lon)
    if not BENGALURU_GRID.contains_rowcol(row, col):
        return _json_response(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": f"Coordinates ({lat}, {lon}) lie outside Bengaluru coverage grid.",
                "bounds": bounds,
            },
        )

    bucket = require_env("ATLAS_BUCKET")
    table_name = require_env("ATLAS_TABLE")
    active_item, mvcc_cache_hit = _get_active_snapshot(city, table_name)
    if active_item is None or not active_item.get("active_run_id"):
        return _json_response(404, {"error": "NO_ACTIVE_RUN", "city": city})

    active_run_id = str(active_item["active_run_id"])
    master_cog_key = _resolve_master_cog_key(active_item, active_run_id)
    hotspots = _get_hotspots(city, active_run_id, bucket, table_name)

    t_cog = time.perf_counter()
    try:
        with _gdal_s3_env():
            src = _get_or_open_cog(bucket, master_cog_key)
            pixel_vals = src.read(window=Window(col, row, 1, 1))[:, 0, 0]
            r0 = max(0, row - 1)
            c0 = max(0, col - 1)
            r1 = min(src.height, row + 2)
            c1 = min(src.width, col + 2)
            neigh_vals = src.read([1, 2], window=Window(c0, r0, c1 - c0, r1 - r0))
    except Exception:
        _evict_cog(bucket, master_cog_key)
        raise
    cog_read_ms = round((time.perf_counter() - t_cog) * 1000.0, 2)

    if len(pixel_vals) < 12:
        raise RuntimeError(
            f"Expected 12-band Master COG at {master_cog_key}, found {len(pixel_vals)} bands"
        )

    m_water = int(pixel_vals[0])
    m_valid = int(pixel_vals[1])
    d_water = int(pixel_vals[2])
    d_valid = int(pixel_vals[3])

    m_freq, m_lo, m_hi = wilson_interval(m_water, m_valid)
    d_freq, d_lo, d_hi = wilson_interval(d_water, d_valid)
    seasonal_delta = m_freq - d_freq

    yearly_monsoon: dict[str, dict[str, float | int]] = {}
    for idx, year in enumerate(HYDROLOGICAL_YEARS):
        yw = int(pixel_vals[4 + 2 * idx])
        yv = int(pixel_vals[5 + 2 * idx])
        yf, _, _ = wilson_interval(yw, yv)
        yearly_monsoon[str(year)] = {
            "water": yw,
            "valid": yv,
            "freq": round(yf, 4),
        }

    neigh_water = neigh_vals[0].astype(np.float64)
    neigh_valid = neigh_vals[1]
    neigh_mask = neigh_valid > 0
    neigh_mean_freq = (
        float((neigh_water[neigh_mask] / neigh_valid[neigh_mask]).mean())
        if np.any(neigh_mask)
        else 0.0
    )

    confidence_tier = classify_confidence_tier(m_valid)
    risk_class = classify_risk(
        monsoon_valid_count=m_valid,
        dry_valid_count=d_valid,
        monsoon_freq=m_freq,
        dry_freq=d_freq,
        seasonal_delta=seasonal_delta,
    )
    nearest_hotspot = _find_nearest_hotspot(lat, lon, hotspots)
    pixel_lat, pixel_lon = BENGALURU_GRID.rowcol_to_latlon(row, col)
    total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)

    return _json_response(
        200,
        {
            "city": city,
            "lat": lat,
            "lon": lon,
            "pixel_lat": round(pixel_lat, 6),
            "pixel_lon": round(pixel_lon, 6),
            "monsoon_water_count": m_water,
            "monsoon_valid_count": m_valid,
            "monsoon_freq": round(m_freq, 4),
            "monsoon_wilson_ci": [round(m_lo, 4), round(m_hi, 4)],
            "dry_water_count": d_water,
            "dry_valid_count": d_valid,
            "dry_freq": round(d_freq, 4),
            "dry_wilson_ci": [round(d_lo, 4), round(d_hi, 4)],
            "seasonal_delta": round(seasonal_delta, 4),
            "yearly_monsoon": yearly_monsoon,
            "neighborhood_60m_mean_monsoon_freq": round(neigh_mean_freq, 4),
            "confidence_tier": confidence_tier,
            "risk_class": risk_class,
            "nearest_hotspot": nearest_hotspot,
            "telemetry": {
                "total_ms": total_ms,
                "cog_read_ms": cog_read_ms,
                "mvcc_cache_hit": mvcc_cache_hit,
                "active_run_id": active_run_id,
                "pixel_row": row,
                "pixel_col": col,
            },
        },
    )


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
    active_item, _ = _get_active_snapshot(city, table_name)
    if active_item is None or not active_item.get("active_run_id"):
        return _json_response(404, {"error": "NO_ACTIVE_RUN", "city": city})

    active_run_id = str(active_item["active_run_id"])
    meta = _ddb_get_item(table_name, f"RUN#{active_run_id}", "META")
    summary = _load_full_summary(bucket, active_run_id, active_item)

    if meta is None and not summary:
        return _json_response(404, {"error": "RUN_NOT_FOUND", "run_id": active_run_id})

    meta_payload = meta if meta is not None else {
        "PK": f"RUN#{active_run_id}",
        "SK": "META",
        "run_id": active_run_id,
        "city": city,
        "status": "COMPLETED",
        **summary,
    }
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
    method, path = _extract_method_and_path(safe_event)

    if method == "OPTIONS":
        return _options_response()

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
