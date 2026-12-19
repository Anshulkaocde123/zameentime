from __future__ import annotations

import json
import logging
import math
import os
import threading
import time
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from typing import Any

import boto3
import numpy as np
import rasterio
from botocore.config import Config
from botocore.exceptions import ClientError
from rasterio.errors import RasterioIOError
from rasterio.session import AWSSession
from rasterio.warp import transform_bounds
from rasterio.windows import Window

from backend.core.config import BENGALURU_BBOX
from backend.core.grid import BENGALURU_GRID
from backend.core.physics import wilson_interval
from backend.lambdas._aws import require_env

logger = logging.getLogger(__name__)

SUPPORTED_CITIES: frozenset[str] = frozenset({"bengaluru"})
ALLOWED_ORIGINS: frozenset[str] = frozenset(
    {
        "https://zameentime.amplify.app",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    }
)
HYDROLOGICAL_YEARS: tuple[int, ...] = (2023, 2024, 2025, 2026)
OVERLAY_NAMES: tuple[str, ...] = (
    "seasonal_expansion",
    "permanent_water",
    "insufficient_data",
    "rgb_dry_best",
    "rgb_monsoon_best",
)

MVCC_TTL_SECONDS: float = 30.0
COG_HANDLE_TTL_SECONDS: float = 900.0
PRESIGNED_URL_TTL_SECONDS: int = 3600
_EARTH_RADIUS_KM: float = 6371.0


class QueryCoreError(Exception):
    """Structured HTTP error raised by shared query helpers."""

    def __init__(self, status_code: int, payload: dict[str, Any]) -> None:
        super().__init__(str(payload.get("message") or payload.get("error") or "Query error"))
        self.status_code = status_code
        self.payload = payload


@dataclass(slots=True)
class _CacheEntry:
    fetched_at: float
    value: Any


_CACHE_LOCK = threading.Lock()
_ACTIVE_CACHE: dict[str, _CacheEntry] = {}
_HOTSPOTS_CACHE: dict[tuple[str, str], _CacheEntry] = {}
_DATASET_CACHE: dict[tuple[str, str], Any] = {}
_COG_OPENED_AT: dict[tuple[str, str], float] = {}


def get_region() -> str:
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
        region_name=get_region(),
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "virtual"},
        ),
    )


@lru_cache(maxsize=1)
def get_dynamodb_resource() -> Any:
    """Return cached boto3 DynamoDB resource using Lambda IAM credentials."""
    return boto3.resource("dynamodb", region_name=get_region())


def clear_caches() -> None:
    """Clear MVCC metadata caches and close any cached rasterio dataset handles."""
    with _CACHE_LOCK:
        _ACTIVE_CACHE.clear()
        _HOTSPOTS_CACHE.clear()
        _COG_OPENED_AT.clear()
        for ds in _DATASET_CACHE.values():
            try:
                if not ds.closed:
                    ds.close()
            except Exception as exc:
                logger.debug("Ignoring dataset close error: %s", exc)
        _DATASET_CACHE.clear()


def from_dynamodb(value: Any) -> Any:
    """Recursively convert DynamoDB Decimal numbers back to native Python int/float."""
    if isinstance(value, Decimal):
        if not value.is_finite():
            return 0.0
        exp = value.as_tuple().exponent
        if isinstance(exp, int) and exp >= 0:
            return int(value)
        return float(value)
    if isinstance(value, dict):
        return {str(k): from_dynamodb(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [from_dynamodb(v) for v in value]
    return value


def extract_request_origin(event: dict[str, Any] | None) -> str | None:
    """Return the incoming Origin header value using case-insensitive key lookup."""
    headers = (event or {}).get("headers")
    if not isinstance(headers, dict):
        return None
    for key, val in headers.items():
        if str(key).strip().lower() == "origin" and val is not None:
            origin = str(val).strip()
            return origin or None
    return None


def build_cors_headers(
    event: dict[str, Any] | None,
    *,
    allow_methods: str,
    allow_headers: str = "Content-Type",
) -> dict[str, str]:
    """Return allowlisted CORS headers (never '*') with Vary: Origin."""
    headers: dict[str, str] = {
        "Access-Control-Allow-Methods": allow_methods,
        "Access-Control-Allow-Headers": allow_headers,
        "Vary": "Origin",
    }
    origin = extract_request_origin(event)
    if origin and origin.lower() in ALLOWED_ORIGINS:
        headers["Access-Control-Allow-Origin"] = origin
    return headers


def json_response(
    status_code: int,
    payload: Any,
    cors_headers: dict[str, str],
) -> dict[str, Any]:
    headers: dict[str, str] = {
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff",
        **cors_headers,
    }
    if status_code >= 400:
        headers["Cache-Control"] = "no-store"
    return {
        "statusCode": status_code,
        "headers": headers,
        "body": json.dumps(payload, separators=(",", ":"), ensure_ascii=False),
    }


def options_response(cors_headers: dict[str, str]) -> dict[str, Any]:
    return {
        "statusCode": 204,
        "headers": {
            "X-Content-Type-Options": "nosniff",
            **cors_headers,
        },
        "body": "",
    }


def extract_method_and_path(event: dict[str, Any]) -> tuple[str, str]:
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


def grid_bounds_payload() -> dict[str, Any]:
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


def ddb_get_item(
    table_name: str,
    pk: str,
    sk: str,
    *,
    ddb_resource: Any = None,
) -> dict[str, Any] | None:
    ddb = ddb_resource if ddb_resource is not None else get_dynamodb_resource()
    table = ddb.Table(table_name)
    resp = table.get_item(Key={"PK": pk, "SK": sk})
    item = resp.get("Item")
    if not item:
        return None
    return from_dynamodb(item)


def get_active_snapshot(
    city: str,
    table_name: str,
    *,
    ddb_resource: Any = None,
) -> tuple[dict[str, Any] | None, bool]:
    """Return ``(active_item, mvcc_cache_hit)`` with a 30s module-level TTL."""
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _ACTIVE_CACHE.get(city)
        if entry is not None and (now - entry.fetched_at) < MVCC_TTL_SECONDS:
            return entry.value, True

    item = ddb_get_item(table_name, f"CITY#{city}", "ACTIVE", ddb_resource=ddb_resource)
    if item is not None:
        with _CACHE_LOCK:
            _ACTIVE_CACHE[city] = _CacheEntry(fetched_at=now, value=item)
    return item, False


def read_s3_json_optional(
    bucket: str,
    key: str,
    *,
    s3_client: Any = None,
) -> Any | None:
    s3 = s3_client if s3_client is not None else get_s3_client()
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


def get_hotspots(
    city: str,
    active_run_id: str,
    bucket: str,
    table_name: str,
    *,
    s3_client: Any = None,
    ddb_resource: Any = None,
) -> list[dict[str, Any]]:
    """Fetch hotspots for ``(city, active_run_id)`` using the 30s MVCC cache."""
    cache_key = (city, active_run_id)
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _HOTSPOTS_CACHE.get(cache_key)
        if entry is not None and (now - entry.fetched_at) < MVCC_TTL_SECONDS:
            return list(entry.value)

    hotspots_item = ddb_get_item(
        table_name, f"CITY#{city}", "HOTSPOTS", ddb_resource=ddb_resource
    )
    hotspots: list[dict[str, Any]] | None = None
    if hotspots_item is not None and isinstance(hotspots_item.get("hotspots"), list):
        item_run_id = hotspots_item.get("run_id")
        if not item_run_id or item_run_id == active_run_id:
            hotspots = list(hotspots_item["hotspots"])

    if hotspots is None:
        s3_hotspots = read_s3_json_optional(
            bucket, f"runs/{active_run_id}/hotspots.json", s3_client=s3_client
        )
        hotspots = list(s3_hotspots) if isinstance(s3_hotspots, list) else []

    with _CACHE_LOCK:
        stale_keys = [k for k in _HOTSPOTS_CACHE if k[0] == city and k != cache_key]
        for k in stale_keys:
            _HOTSPOTS_CACHE.pop(k, None)
        _HOTSPOTS_CACHE[cache_key] = _CacheEntry(fetched_at=now, value=hotspots)

    return list(hotspots)


def resolve_master_cog_key(active_item: dict[str, Any], active_run_id: str) -> str:
    summary = active_item.get("summary")
    if isinstance(active_item.get("master_cog_key"), str) and active_item["master_cog_key"]:
        return str(active_item["master_cog_key"])
    if isinstance(summary, dict) and isinstance(summary.get("master_cog_key"), str):
        if summary["master_cog_key"]:
            return str(summary["master_cog_key"])
    s3_prefix = str(active_item.get("s3_prefix") or f"runs/{active_run_id}").strip("/")
    return f"{s3_prefix}/master_atlas.tif"


def gdal_s3_env() -> rasterio.Env:
    """Create a private S3 GDAL environment backed by the Lambda IAM execution role."""
    return rasterio.Env(
        AWSSession(boto3.Session(), aws_unsigned=False),
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
        VSI_CACHE="TRUE",
        VSI_CACHE_SIZE="67108864",
    )


def get_or_open_cog(bucket: str, master_cog_key: str) -> Any:
    """Return cached open rasterio dataset handle, refreshing after TTL or key change."""
    cache_key = (bucket, master_cog_key)
    now = time.monotonic()
    with _CACHE_LOCK:
        ds = _DATASET_CACHE.get(cache_key)
        opened_at = _COG_OPENED_AT.get(cache_key)
        expired = opened_at is None or (now - opened_at) >= COG_HANDLE_TTL_SECONDS
        if ds is not None and not ds.closed and not expired:
            return ds

        # Close stale or expired dataset handles before opening a fresh snapshot handle.
        for old_key, old_ds in list(_DATASET_CACHE.items()):
            _DATASET_CACHE.pop(old_key, None)
            _COG_OPENED_AT.pop(old_key, None)
            try:
                if not old_ds.closed:
                    old_ds.close()
            except Exception as exc:
                logger.debug("Ignoring dataset close error: %s", exc)

    vsis3_uri = f"/vsis3/{bucket}/{master_cog_key.lstrip('/')}"
    new_ds = rasterio.open(vsis3_uri)

    with _CACHE_LOCK:
        existing = _DATASET_CACHE.get(cache_key)
        existing_at = _COG_OPENED_AT.get(cache_key)
        if (
            existing is not None
            and not existing.closed
            and existing_at is not None
            and (time.monotonic() - existing_at) < COG_HANDLE_TTL_SECONDS
        ):
            new_ds.close()
            return existing
        _DATASET_CACHE[cache_key] = new_ds
        _COG_OPENED_AT[cache_key] = time.monotonic()
        return new_ds


def evict_cog(bucket: str, master_cog_key: str) -> None:
    cache_key = (bucket, master_cog_key)
    with _CACHE_LOCK:
        ds = _DATASET_CACHE.pop(cache_key, None)
        _COG_OPENED_AT.pop(cache_key, None)
    if ds is not None:
        try:
            if not ds.closed:
                ds.close()
        except Exception as exc:
            logger.debug("Ignoring dataset close error: %s", exc)


def _read_cog_windows(
    bucket: str,
    master_cog_key: str,
    row: int,
    col: int,
) -> tuple[np.ndarray, np.ndarray]:
    with gdal_s3_env():
        src = get_or_open_cog(bucket, master_cog_key)
        pixel_vals = src.read(window=Window(col, row, 1, 1))[:, 0, 0]
        r0 = max(0, row - 1)
        c0 = max(0, col - 1)
        r1 = min(src.height, row + 2)
        c1 = min(src.width, col + 2)
        neigh_vals = src.read([1, 2], window=Window(c0, r0, c1 - c0, r1 - r0))
        return pixel_vals, neigh_vals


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


def find_nearest_hotspot(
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


def load_full_summary(
    bucket: str,
    active_run_id: str,
    active_item: dict[str, Any],
    *,
    s3_client: Any = None,
) -> dict[str, Any]:
    embedded = active_item.get("summary")
    summary: dict[str, Any] = dict(embedded) if isinstance(embedded, dict) else {}
    needs_s3 = (
        not summary
        or "calibration_validation" not in summary
        or "overlay_keys" not in summary
    )
    if needs_s3:
        s3_summary = read_s3_json_optional(
            bucket, f"runs/{active_run_id}/summary.json", s3_client=s3_client
        )
        if isinstance(s3_summary, dict):
            summary = {**s3_summary, **summary}
    return summary


def validate_city(raw_city: Any) -> str:
    """Validate optional city parameter without echoing untrusted user input on error."""
    if raw_city is None:
        return "bengaluru"
    if not isinstance(raw_city, str):
        raise QueryCoreError(
            400,
            {
                "error": "UNSUPPORTED_CITY",
                "message": "Unsupported city parameter.",
                "supported_cities": sorted(SUPPORTED_CITIES),
            },
        )
    city_norm = raw_city.strip().lower()
    if not city_norm:
        return "bengaluru"
    if city_norm not in SUPPORTED_CITIES:
        raise QueryCoreError(
            400,
            {
                "error": "UNSUPPORTED_CITY",
                "message": "Unsupported city parameter.",
                "supported_cities": sorted(SUPPORTED_CITIES),
            },
        )
    return city_norm


def validate_coordinates(
    raw_lat: Any,
    raw_lon: Any,
    *,
    missing_message: str = "Parameters 'lat' and 'lon' are required.",
) -> tuple[float, float, int, int]:
    """Validate WGS84 coordinates and verify they lie inside ``BENGALURU_GRID``."""
    bounds = grid_bounds_payload()
    if raw_lat is None or raw_lon is None:
        raise QueryCoreError(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": missing_message,
                "bounds": bounds,
            },
        )
    if isinstance(raw_lat, bool) or isinstance(raw_lon, bool):
        raise QueryCoreError(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": "Coordinates 'lat' and 'lon' must be finite numbers.",
                "bounds": bounds,
            },
        )
    try:
        lat = float(raw_lat)
        lon = float(raw_lon)
    except (TypeError, ValueError) as exc:
        raise QueryCoreError(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": "Coordinates 'lat' and 'lon' must be finite numbers.",
                "bounds": bounds,
            },
        ) from exc

    if (
        not math.isfinite(lat)
        or not math.isfinite(lon)
        or not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0)
    ):
        raise QueryCoreError(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": "Coordinates must be finite WGS84 lat/lon values.",
                "bounds": bounds,
            },
        )

    row, col = BENGALURU_GRID.latlon_to_rowcol(lat, lon)
    if not BENGALURU_GRID.contains_rowcol(row, col):
        raise QueryCoreError(
            400,
            {
                "error": "OUT_OF_BOUNDS",
                "message": "Coordinates lie outside Bengaluru coverage grid.",
                "bounds": bounds,
            },
        )

    return lat, lon, row, col


def query_pixel_telemetry(
    city: str,
    lat: float,
    lon: float,
    *,
    s3_client: Any = None,
    ddb_resource: Any = None,
    t_start: float | None = None,
) -> dict[str, Any]:
    """Execute O(1) /vsis3/ Master COG read, Wilson CI, risk classification & nearest hotspot."""
    start_time = t_start if t_start is not None else time.perf_counter()
    city_norm = validate_city(city)

    lat_val, lon_val, row, col = validate_coordinates(lat, lon)
    bucket = require_env("ATLAS_BUCKET")
    table_name = require_env("ATLAS_TABLE")

    s3 = s3_client if s3_client is not None else get_s3_client()
    ddb = ddb_resource if ddb_resource is not None else get_dynamodb_resource()

    active_item, mvcc_cache_hit = get_active_snapshot(
        city_norm, table_name, ddb_resource=ddb
    )
    if active_item is None or not active_item.get("active_run_id"):
        raise QueryCoreError(404, {"error": "NO_ACTIVE_RUN", "city": city_norm})

    active_run_id = str(active_item["active_run_id"])
    master_cog_key = resolve_master_cog_key(active_item, active_run_id)
    hotspots = get_hotspots(
        city_norm,
        active_run_id,
        bucket,
        table_name,
        s3_client=s3,
        ddb_resource=ddb,
    )

    t_cog = time.perf_counter()
    try:
        pixel_vals, neigh_vals = _read_cog_windows(bucket, master_cog_key, row, col)
    except RasterioIOError:
        evict_cog(bucket, master_cog_key)
        try:
            pixel_vals, neigh_vals = _read_cog_windows(bucket, master_cog_key, row, col)
        except Exception:
            evict_cog(bucket, master_cog_key)
            raise
    except Exception:
        evict_cog(bucket, master_cog_key)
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
    nearest_hotspot = find_nearest_hotspot(lat_val, lon_val, hotspots)
    pixel_lat, pixel_lon = BENGALURU_GRID.rowcol_to_latlon(row, col)
    total_ms = round((time.perf_counter() - start_time) * 1000.0, 2)

    return {
        "city": city_norm,
        "lat": lat_val,
        "lon": lon_val,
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
    }
