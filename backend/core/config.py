from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

Season = Literal["dry", "monsoon"]

EARTH_SEARCH_STAC_URL: str = "https://earth-search.aws.element84.com/v1"
SENTINEL2_COLLECTION: str = "sentinel-2-c1-l2a"

# Covers Bellandur, Varthur, Yemalur, Ecospace, Mahadevapura, Whitefield,
# and Indiranagar dry control (min_lon, min_lat, max_lon, max_lat).
BENGALURU_BBOX: tuple[float, float, float, float] = (77.58, 12.88, 77.78, 13.06)

# Calibration points as (lat, lon) in WGS84.
CALIBRATION_POINTS: dict[str, tuple[float, float]] = {
    "ulsoor_lake": (12.9818, 77.6203),
    "bellandur_lake": (12.9369, 77.6685),
    "varthur_lake": (12.9482, 77.7418),
    "ecospace_orr": (12.9279, 77.6810),
    "indiranagar_control": (12.9784, 77.6408),
}

DEFAULT_YEARS: tuple[int, ...] = (2022, 2023, 2024, 2025, 2026)

# Post-Jan 2022 Sentinel-2 L2A Collection 1 radiometric scaling constants.
S2_NODATA: int = 0
S2_SCALE: float = 0.0001
S2_OFFSET: float = -0.1


@dataclass(frozen=True, slots=True)
class SeasonWindow:
    """Inclusive month-day window for a seasonal analysis period."""

    name: Season
    start_month: int
    start_day: int
    end_month: int
    end_day: int

    def date_range(self, year: int) -> tuple[str, str]:
        """Return ISO-8601 UTC start/end timestamps for the given year."""
        start = f"{year:04d}-{self.start_month:02d}-{self.start_day:02d}T00:00:00Z"
        end = f"{year:04d}-{self.end_month:02d}-{self.end_day:02d}T23:59:59Z"
        return start, end


SEASON_WINDOWS: dict[Season, SeasonWindow] = {
    "dry": SeasonWindow(
        name="dry",
        start_month=2,
        start_day=15,
        end_month=4,
        end_day=15,
    ),
    "monsoon": SeasonWindow(
        name="monsoon",
        start_month=6,
        start_day=1,
        end_month=11,
        end_day=15,
    ),
}
