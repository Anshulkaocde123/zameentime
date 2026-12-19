from __future__ import annotations

import math
import os
from datetime import UTC, datetime
from decimal import Decimal
from functools import lru_cache
from typing import Any

import boto3


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(UTC).isoformat()


def require_env(name: str) -> str:
    """Return a required environment variable or raise a clear RuntimeError."""
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


@lru_cache(maxsize=1)
def get_s3_client() -> Any:
    """Return cached boto3 S3 client using Lambda IAM credentials."""
    return boto3.client("s3")


@lru_cache(maxsize=1)
def get_dynamodb_resource() -> Any:
    """Return cached boto3 DynamoDB resource using Lambda IAM credentials."""
    return boto3.resource("dynamodb")


def to_dynamodb_safe(value: Any) -> Any:
    """Recursively convert Python floats into DynamoDB-compatible Decimals."""
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            return Decimal("0")
        return Decimal(str(value))
    if isinstance(value, int):
        return value
    if isinstance(value, dict):
        return {str(k): to_dynamodb_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_dynamodb_safe(v) for v in value]
    return value
