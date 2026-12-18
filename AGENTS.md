# ZameenTime: Water Atlas — Project Rules (`AGENTS.md`)

## Environment & AWS
- **Language / Runtime:** Python 3.12, managed with `uv`.
- **AWS Region:** `us-west-2` (Oregon)
- **AWS CLI Profile:** `winterhacks`

## Architecture
- **Offline Batch Precompute:** Process Sentinel-2 imagery over the Bengaluru 25×25 km bounding box -> generate Master Cloud-Optimized GeoTIFF (COG) + PNG overlays hosted on S3 / CloudFront.
- **Serve Plane:** Sub-100ms Serve Plane API + Strands Agent reading precomputed artifacts and calibrated statistics.

## Strict Remote-Sensing Physics
- **Data Source:** Sentinel-2 Collection 1 Level-2A (`sentinel-2-c1-l2a`) via Earth Search v1 (`https://earth-search.aws.element84.com/v1`).
- **Radiometric Scaling (post-Jan 2022 baseline):**
  - `nodata = 0`
  - `scale = 0.0001`
  - `offset = -0.1`
  - **CRITICAL:** Always mask `0` (`nodata`) **BEFORE** applying `scale` and `offset`. Never apply the `-0.1` offset to NoData pixels.
- **Cloud & Shadow Masking (`SCL`):**
  - Exclude `0` (nodata), `1` (saturated/defective), `8` (cloud medium prob), `9` (cloud high prob), and `10` (thin cirrus).
  - For `3` (cloud shadow), exclude **only** pixels within a 2-pixel dilation of clouds (`8, 9, 10`) so dark permanent water bodies are not falsely masked as cloud shadows.
- **Water Detection:**
  - `MNDWI = (green - swir16) / (green + swir16 + 1e-6)` > `0.0`
  - `NDWI = (green - nir) / (green + nir + 1e-6)` > `-0.1`
  - Filter isolated specks using 8-connected component labeling (`min_blob_pixels = 8`).

## Statistical Integrity
- **Never hallucinate metrics or fake telemetry.** Every reported statistic must come from actual processed rasters or verified STAC metadata.
- **Confidence Intervals:** All water coverage confidence intervals use Wilson 95% score intervals (`z = 1.96`) on `water_count / valid_count`, returning `(0.0, 0.0, 0.0)` when `valid_count == 0`.
