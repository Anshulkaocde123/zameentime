from __future__ import annotations

import io
import time
from collections.abc import Mapping
from typing import Any

import numpy as np

from backend.core.grid import BENGALURU_GRID
from backend.core.stac import ARCHIVE_SIZE_BANDS
from backend.core.worker_logic import process_scene
from backend.lambdas._aws import get_s3_client, require_env


def _compute_archive_bytes(scene: Mapping[str, Any]) -> int:
    """Sum STAC ``file:size`` across scl, green, nir, swir16 if present in manifest, else 0."""
    raw_sizes = scene.get("file_sizes") or scene.get("file:size")
    if not isinstance(raw_sizes, Mapping):
        return 0
    total = 0
    for band in ARCHIVE_SIZE_BANDS:
        val = raw_sizes.get(band)
        if isinstance(val, (int, float)) and not isinstance(val, bool) and val >= 0:
            total += int(val)
    return total


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """Raster Worker Lambda: processes one scene on BENGALURU_GRID and persists compressed mask."""
    run_id = str(event["run_id"]).strip()
    if not run_id:
        raise ValueError("Missing non-empty 'run_id' in worker event")
    scene: dict[str, Any] = dict(event["scene"])
    bucket = require_env("ATLAS_BUCKET")

    t0 = time.perf_counter()
    outcome = process_scene(scene, BENGALURU_GRID)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    water_fraction = (
        round(float(outcome.water_count) / float(outcome.valid_count), 6)
        if outcome.status == "PROCESSED" and outcome.valid_count > 0
        else 0.0
    )
    archive_bytes = _compute_archive_bytes(scene)
    visual_href = str(scene.get("assets", {}).get("visual") or "") or None

    mask_key: str | None = None
    if outcome.status == "PROCESSED":
        if outcome.water is None or outcome.valid is None:
            raise RuntimeError(f"PROCESSED outcome for {outcome.scene_id} is missing mask arrays")
        mask_key = f"runs/{run_id}/masks/{outcome.year}_{outcome.season}_{outcome.scene_id}.npz"
        buf = io.BytesIO()
        np.savez_compressed(
            buf,
            water=outcome.water.astype(np.uint8, copy=False),
            valid=outcome.valid.astype(np.uint8, copy=False),
        )
        get_s3_client().put_object(
            Bucket=bucket,
            Key=mask_key,
            Body=buf.getvalue(),
            ContentType="application/octet-stream",
        )

    return {
        "scene_id": outcome.scene_id,
        "year": outcome.year,
        "season": outcome.season,
        "status": outcome.status,
        "clear_fraction": round(float(outcome.clear_fraction), 6),
        "water_fraction": water_fraction,
        "bands_opened": len(outcome.bands_opened),
        "archive_bytes": archive_bytes,
        "elapsed_ms": elapsed_ms,
        "mask_key": mask_key,
        "visual_href": visual_href,
    }
