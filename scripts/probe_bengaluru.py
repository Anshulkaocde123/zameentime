from __future__ import annotations

from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from backend.core.config import CALIBRATION_POINTS
from backend.core.grid import BENGALURU_GRID, CanonicalGrid
from backend.core.stac import build_manifest, fetch_bengaluru_scenes
from backend.core.worker_logic import SceneOutcome, process_scene


def _save_mask_png(valid: np.ndarray, water: np.ndarray, out_path: Path) -> None:
    """Save an RGB diagnostic PNG: water=cyan, dry land=dark slate, cloud/invalid=gray."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    h, w = valid.shape
    rgb = np.zeros((h, w, 3), dtype=np.uint8)
    valid_b = valid.astype(bool)
    water_b = water.astype(bool)
    rgb[~valid_b] = (90, 90, 90)
    rgb[valid_b & ~water_b] = (18, 24, 32)
    rgb[water_b] = (0, 190, 255)
    Image.fromarray(rgb, mode="RGB").save(out_path)


def _pick_representative_scene(
    scenes: list[dict[str, Any]],
    season: str,
    preferred_year: int = 2023,
    preferred_month: int | None = None,
) -> dict[str, Any]:
    """Select a representative scene for ``season`` preferring ``preferred_year``."""
    pool = [s for s in scenes if s["season"] == season]
    if not pool:
        raise RuntimeError(f"No candidate scenes found for season={season!r}")

    if preferred_month is not None:
        exact = [
            s for s in pool if s["year"] == preferred_year and s["month"] == preferred_month
        ]
        if exact:
            return min(exact, key=lambda s: s["cloud_cover"])

    year_pool = [s for s in pool if s["year"] == preferred_year]
    if year_pool:
        return min(year_pool, key=lambda s: s["cloud_cover"])

    return min(pool, key=lambda s: s["cloud_cover"])


def _print_summary_table(scenes: list[dict[str, Any]]) -> None:
    grouped: dict[tuple[int, str], list[dict[str, Any]]] = defaultdict(list)
    for scene in scenes:
        grouped[(scene["year"], scene["season"])].append(scene)

    print(
        "\n=== Bengaluru Sentinel-2 Candidate Scenes "
        "(dry: top 2/mo <35%; monsoon: top 4/mo <85%) ==="
    )
    print(f"{'Year':<6} {'Season':<9} {'Count':<7} {'Min Cloud %':<13} {'Sample Scene ID'}")
    print("-" * 78)
    for year, season in sorted(grouped):
        items = grouped[(year, season)]
        best = min(items, key=lambda s: s["cloud_cover"])
        print(
            f"{year:<6} {season:<9} {len(items):<7} "
            f"{best['cloud_cover']:<13.2f} {best['id']}"
        )
    print(f"Total deduplicated scenes: {len(scenes)}\n")


def _sample_calibration_points(outcome: SceneOutcome, grid: CanonicalGrid) -> None:
    if outcome.valid is None or outcome.water is None:
        return
    print("  Calibration point samples:")
    for name, (lat, lon) in CALIBRATION_POINTS.items():
        row, col = grid.latlon_to_rowcol(lat, lon)
        if not grid.contains_rowcol(row, col):
            print(f"    - {name:<20}: OUT OF BOUNDS ({row}, {col})")
            continue
        v = int(outcome.valid[row, col])
        w = int(outcome.water[row, col])
        print(
            f"    - {name:<20}: row={row:<4} col={col:<4} "
            f"valid={v} water={w}"
        )


def main() -> None:
    scenes = fetch_bengaluru_scenes()
    manifest = build_manifest(scenes=scenes)
    _print_summary_table(manifest)

    print(
        f"Canonical grid: CRS={BENGALURU_GRID.crs.to_string()} "
        f"shape={BENGALURU_GRID.shape} res={BENGALURU_GRID.resolution}m\n"
    )

    dry_scene = _pick_representative_scene(
        manifest, season="dry", preferred_year=2023, preferred_month=3
    )
    monsoon_scene = _pick_representative_scene(
        manifest, season="monsoon", preferred_year=2023, preferred_month=10
    )

    tmp_dir = Path("tmp")
    for label, scene in [("dry", dry_scene), ("monsoon", monsoon_scene)]:
        outcome = process_scene(scene, BENGALURU_GRID)
        est, lo, hi = outcome.wilson_95
        total_px = BENGALURU_GRID.height * BENGALURU_GRID.width
        clear_pct = 100.0 * outcome.clear_fraction

        print(f"[{label.upper()}] {outcome.scene_key} ({outcome.datetime})")
        print(f"  Status          : {outcome.status} (opened={outcome.bands_opened})")
        print(f"  Grid shape      : {BENGALURU_GRID.shape} (20m)")
        print(f"  Scene cloud %   : {outcome.cloud_cover:.2f}%")
        print(f"  Clear pixel %   : {clear_pct:.2f}% ({outcome.valid_count}/{total_px})")
        print(
            f"  Water pixel %   : {100.0 * est:.2f}% "
            f"(95% Wilson CI: [{100.0 * lo:.2f}%, {100.0 * hi:.2f}%], "
            f"{outcome.water_count} px)"
        )
        print(f"  Read time (s)   : {outcome.read_seconds:.2f}s")
        _sample_calibration_points(outcome, BENGALURU_GRID)

        if outcome.valid is not None and outcome.water is not None:
            out_png = tmp_dir / f"{label}_mask.png"
            _save_mask_png(outcome.valid, outcome.water, out_png)
            print(f"  Saved PNG       : {out_png}")
        print()


if __name__ == "__main__":
    main()
