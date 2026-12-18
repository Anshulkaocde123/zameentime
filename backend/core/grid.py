from __future__ import annotations

import math
from dataclasses import dataclass
from functools import lru_cache

from pyproj import Transformer
from rasterio.crs import CRS
from rasterio.transform import Affine, rowcol, xy
from rasterio.warp import transform_bounds
from rasterio.windows import Window, from_bounds

from backend.core.config import BENGALURU_BBOX

BENGALURU_UTM_EPSG: int = 32643
CANONICAL_RESOLUTION_M: float = 20.0


@lru_cache(maxsize=8)
def _get_transformer(src_crs: str, dst_crs: str) -> Transformer:
    return Transformer.from_crs(src_crs, dst_crs, always_xy=True)


@dataclass(frozen=True, slots=True)
class CanonicalGrid:
    """Immutable canonical UTM spatial grid for deterministic pixel-aligned processing."""

    crs: CRS
    transform: Affine
    width: int
    height: int
    bounds_utm: tuple[float, float, float, float]
    resolution: float = CANONICAL_RESOLUTION_M

    @classmethod
    def from_bbox(
        cls,
        bbox: tuple[float, float, float, float] = BENGALURU_BBOX,
        resolution: float = CANONICAL_RESOLUTION_M,
        epsg: int = BENGALURU_UTM_EPSG,
    ) -> CanonicalGrid:
        """Build a canonical grid snapped to exact ``resolution`` multiples in ``EPSG:{epsg}``."""
        if resolution <= 0:
            raise ValueError(f"resolution must be positive, got {resolution}")

        crs = CRS.from_epsg(epsg)
        raw_min_x, raw_min_y, raw_max_x, raw_max_y = transform_bounds(
            "EPSG:4326", crs, *bbox, densify_pts=21
        )
        min_x = math.floor(raw_min_x / resolution) * resolution
        min_y = math.floor(raw_min_y / resolution) * resolution
        max_x = math.ceil(raw_max_x / resolution) * resolution
        max_y = math.ceil(raw_max_y / resolution) * resolution

        width = int(round((max_x - min_x) / resolution))
        height = int(round((max_y - min_y) / resolution))
        transform = Affine(resolution, 0.0, min_x, 0.0, -resolution, max_y)
        bounds_utm = (min_x, min_y, max_x, max_y)
        return cls(
            crs=crs,
            transform=transform,
            width=width,
            height=height,
            bounds_utm=bounds_utm,
            resolution=resolution,
        )

    @property
    def shape(self) -> tuple[int, int]:
        """Return canonical ``(height, width)`` shape."""
        return (self.height, self.width)

    def window_in_raster(self, src_transform: Affine) -> Window:
        """Return the raster window covering ``self.bounds_utm``."""
        return from_bounds(*self.bounds_utm, transform=src_transform)

    def contains_rowcol(self, row: int, col: int) -> bool:
        """Return True if ``(row, col)`` lies inside the canonical grid."""
        return 0 <= row < self.height and 0 <= col < self.width

    def latlon_to_rowcol(self, lat: float, lon: float) -> tuple[int, int]:
        """Convert WGS84 ``(lat, lon)`` to canonical integer ``(row, col)``."""
        transformer = _get_transformer("EPSG:4326", self.crs.to_string())
        x, y = transformer.transform(lon, lat)
        r, c = rowcol(self.transform, x, y)
        return (int(r), int(c))

    def rowcol_to_latlon(self, row: int, col: int) -> tuple[float, float]:
        """Convert canonical ``(row, col)`` pixel center to WGS84 ``(lat, lon)``."""
        x, y = xy(self.transform, row, col, offset="center")
        transformer = _get_transformer(self.crs.to_string(), "EPSG:4326")
        lon, lat = transformer.transform(x, y)
        return (float(lat), float(lon))


BENGALURU_GRID: CanonicalGrid = CanonicalGrid.from_bbox(
    bbox=BENGALURU_BBOX,
    resolution=CANONICAL_RESOLUTION_M,
    epsg=BENGALURU_UTM_EPSG,
)
