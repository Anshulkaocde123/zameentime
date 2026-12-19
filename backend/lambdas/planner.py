from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from typing import Any

from backend.core.stac import build_manifest
from backend.lambdas._aws import (
    get_dynamodb_resource,
    get_s3_client,
    require_env,
    to_dynamodb_safe,
    utc_now_iso,
)

HYDROLOGICAL_YEARS: tuple[int, ...] = (2023, 2024, 2025, 2026)
SUPPORTED_CITIES: frozenset[str] = frozenset({"bengaluru"})


def _resolve_run_id(city: str, raw_run_id: Any) -> str:
    if isinstance(raw_run_id, str) and raw_run_id.strip():
        return raw_run_id.strip()
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    return f"{city}-{stamp}"


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """STAC Planner Lambda: builds 4-year manifest, writes Claim-Check to S3, seeds DynamoDB."""
    city = str((event or {}).get("city") or "bengaluru").strip().lower()
    if city not in SUPPORTED_CITIES:
        raise ValueError(f"Unsupported city {city!r}; expected one of {sorted(SUPPORTED_CITIES)}")

    run_id = _resolve_run_id(city, (event or {}).get("run_id"))
    bucket = require_env("ATLAS_BUCKET")
    table_name = require_env("ATLAS_TABLE")
    max_concurrency = max(1, int(os.environ.get("MAX_CONCURRENCY", "8")))

    manifest = build_manifest(years=HYDROLOGICAL_YEARS)
    manifest_key = f"runs/{run_id}/manifest.json"
    manifest_body = json.dumps(manifest, separators=(",", ":")).encode("utf-8")

    s3 = get_s3_client()
    s3.put_object(
        Bucket=bucket,
        Key=manifest_key,
        Body=manifest_body,
        ContentType="application/json",
    )

    total_planned = len(manifest)
    started_at = utc_now_iso()
    table = get_dynamodb_resource().Table(table_name)
    table.put_item(
        Item=to_dynamodb_safe(
            {
                "PK": f"RUN#{run_id}",
                "SK": "META",
                "run_id": run_id,
                "city": city,
                "status": "RUNNING",
                "total_planned": total_planned,
                "manifest_bucket": bucket,
                "manifest_key": manifest_key,
                "years": list(HYDROLOGICAL_YEARS),
                "started_at": started_at,
            }
        )
    )

    return {
        "city": city,
        "run_id": run_id,
        "manifest_bucket": bucket,
        "manifest_key": manifest_key,
        "total_planned": total_planned,
        "max_concurrency": max_concurrency,
    }
