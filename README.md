# ZameenTime: Water Atlas

**4-year Sentinel-2 urban flood & water-body monitoring for Bengaluru (2023–2026).**

ZameenTime Water Atlas processes multi-year Sentinel-2 Collection 1 Level-2A imagery across a canonical 25×25 km Bengaluru grid (`EPSG:32643`, 20m resolution) to separate permanent lakes from monsoon-driven urban water expansion, expose sub-50ms pixel hydrology reports over HTTP API v2, and generate grounded bilingual (English / Hindi) AI Hydrologist text and neural voice briefs.

---

## Architecture Flow

```text
STAC Planner (Earth Search v1)
  │  queries 2023–2026 dry + monsoon Sentinel-2 L2A scenes
  ▼
S3 Claim-Check (runs/<run_id>/manifest.json)
  │
  ▼
AWS Step Functions Distributed Map (50x Concurrency)
  │  ┌──────────────────────────────────────────────────────────┐
  │  │ SCL Predicate Pushdown Workers                           │
  │  │ • Inspects SCL band first; skips cloudy scenes before    │
  │  │   reading spectral bands                                 │
  │  │ • Masks nodata=0 before scale=0.0001 / offset=-0.1       │
  │  │ • 2-px cloud dilation for SCL=3 shadow masking           │
  │  │ • MNDWI > 0.0 & NDWI > -0.1 + 8-connected despeckling    │
  │  └──────────────────────────────────────────────────────────┘
  ▼
Commutative Monoid Reducer
  │  • Sums per-scene (water, valid) uint16 masks deterministically
  │  • Writes 12-band tiled DEFLATE Master COG (master_atlas.tif)
  │  • Renders 5 EPSG:3857 PNG overlays (with de-noised ≥ +12% surge ramp)
  │  • Extracts Top 15 seasonal hotspots & 5-point calibration checks
  ▼
Atomic DynamoDB MVCC Snapshot Swap (CITY#bengaluru / ACTIVE)
  │
  ├──▶ Sub-50ms Private /vsis3/ HTTP API v2 (GET /v1/atlas, /v1/query, /v1/runs)
  └──▶ Grounded Amazon Bedrock Nova Lite + Amazon Polly Kajal (EN/HI) Voice Briefs
       (POST /v1/explain with S3 brief & MP3 memoization)
```

---

## Verified Live AWS Benchmarks (`us-west-2`)

| Stage | Verified Result |
| :--- | :--- |
| **Distributed Batch Scan** | **83** scenes planned / **43.70 GB** Sentinel-2 L2A scanned in **~41s** wall-clock |
| **Distributed Map Concurrency** | **50x** parallel workers · **2.43s** mean worker latency · **0** failures |
| **SCL Predicate Pushdown** | **45** spectral bands skipped before reading reflectance COGs |
| **Serve Plane (`/v1/query`)** | **11–44 ms** warm Master COG byte-range queries via private `/vsis3/` |
| **AI + Voice Brief (`/v1/explain`)** | **60.8 ms** cached Bedrock Nova Lite + Polly Kajal EN/HI briefs |

---

## Remote-Sensing Physics & Statistical Guarantees

- **Source:** Sentinel-2 Collection 1 Level-2A (`sentinel-2-c1-l2a`) via Earth Search v1 (`https://earth-search.aws.element84.com/v1`).
- **Radiometric Scaling (post-Jan 2022 baseline):** `nodata = 0` is masked **before** applying `scale = 0.0001` and `offset = -0.1`.
- **Cloud & Shadow Masking:** Excludes `SCL` classes `0` (nodata), `1` (saturated), `8` (medium cloud), `9` (high cloud), and `10` (thin cirrus); excludes `3` (cloud shadow) only within a 2-pixel dilation of clouds (`8, 9, 10`) to preserve dark permanent water.
- **Water Classification & Despeckling:** `MNDWI > 0.0` and `NDWI > -0.1`, filtered with 8-connected component labeling (`min_blob_pixels = 8`).
- **Confidence Intervals:** All frequency estimates report 95% Wilson score intervals (`z = 1.96`).
- **De-noised Seasonal Surge Overlay:** Pixels with `seasonal_delta < 0.12`, `monsoon_water_count < 2`, or `monsoon_valid_count < 2` render transparently (`alpha = 0`), while genuine surge (`>= 0.12`) ramps smoothly across cyan (`0.12–0.25`), warm amber (`0.25–0.45`), and crimson/coral (`>= 0.45`).

---

## Repository Layout

- `backend/core/` — Canonical `EPSG:32643` 20m grid, STAC manifest builder, radiometric & SCL physics, worker logic
- `backend/lambdas/` — Planner, Raster Worker, Monoid Reducer/Publisher, `/vsis3/` Serve API, Bedrock + Polly Explain API
- `statemachine/water_atlas.asl.json` — Step Functions Distributed Map definition
- `template.yaml` & `samconfig.toml` — AWS SAM infrastructure (`us-west-2`, container Lambdas, HTTP API v2, DynamoDB, private S3)
- `frontend/` — React 19 + TypeScript + Tailwind CSS v4 + MapLibre GL interactive atlas UI
- `tests/` — Pytest suite covering physics, grid/worker logic, batch pipeline, serve API, and explain API

---

## Local Development & Verification

### Backend (Python 3.12 + `uv`)

```bash
uv sync --dev
uv run pytest -v
uv run ruff check .
```

### Frontend (React + Vite + Vitest)

```bash
cd frontend
npm install
cp .env.example .env.local   # set VITE_API_BASE_URL to your HTTP API v2 endpoint
npm run dev
```

Verify frontend tests, TypeScript types, and production bundle:

```bash
cd frontend
npm run test
npx tsc --noEmit
npm run build
```

---

## AWS SAM Validation & Deployment (`us-west-2`)

```bash
sam validate --lint
sam build
sam deploy --profile winterhacks
```

`samconfig.toml` targets stack `zameentime-atlas` in `us-west-2` with `MaxConcurrency="50"` and AWS CLI profile `winterhacks`.
