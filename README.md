# ZameenTime: Water Atlas

[![ZameenTime CI](https://github.com/Anshulkaocde123/zameentime/actions/workflows/ci.yml/badge.svg)](https://github.com/Anshulkaocde123/zameentime/actions/workflows/ci.yml)
[![Live App](https://img.shields.io/badge/Live_App-zameentime.amplify.app-10B981?style=flat-square)](https://zameentime.amplify.app/)
[![Live API Health](https://img.shields.io/badge/API_Health-us--west--2_OK-38BDF8?style=flat-square)](https://d7ookb0yx6.execute-api.us-west-2.amazonaws.com/v1/health)

**December's dry-season blindspot: expose 4-year monsoon flood risk on any 20m Bengaluru plot before signing a winter lease or starting pre-monsoon drain desilting.**

- **Live App:** https://zameentime.amplify.app/
- **Live API Health:** https://d7ookb0yx6.execute-api.us-west-2.amazonaws.com/v1/health

ZameenTime Water Atlas processes multi-year Sentinel-2 Collection 1 Level-2A imagery across a canonical 25×25 km Bengaluru grid (`EPSG:32643`, 20m resolution) to expose seasonal flood plains hidden beneath dry winter ground, serve sub-50ms pixel hydrology reports over HTTP API v2, and generate grounded bilingual (English / Hindi) AI Hydrologist text and neural voice briefs.

---

## Live Production Visuals (`1440×900`)

### 1. Winter Flood Risk Atlas & Progressive Pin Inspector
![ZameenTime Bengaluru Flood Risk Atlas](docs/screenshots/01-flood-risk-atlas.png)

### 2. True-Color Dry (Apr 2025) vs. Monsoon (Oct 2026) Curtain Swipe
![Dry vs Monsoon Satellite Curtain Swipe](docs/screenshots/02-curtain-satellite-swipe.png)

### 3. System X-Ray · Live AWS Batch, FinOps & 5-Point Ground-Truth Telemetry
![System X-Ray AWS Telemetry Modal](docs/screenshots/03-system-xray-modal.png)

---

## The December Winter Blindspot

Every December—Bengaluru's dry winter peak—homebuyers sign apartment leases and municipal engineers plan pre-monsoon civil works while flood-prone lake fringes, encroached rajakaluves, and low-lying ORR basements appear bone-dry. ZameenTime surfaces **4 years of monsoon vs. dry Sentinel-2 evidence** right inside the winter decision window:

- **Homebuyer / Tenant Due Diligence:** Instant deterministic **Winter Decision Card** (Red / Amber / Green verdicts), 4-year monsoon vs. dry pass frequencies with 95% Wilson confidence intervals, 24-locality + coordinate search, shareable `?lat=&lon=&mode=` plot permalinks, and one-click **Winter Inspection Memo (`.txt`)** export.
- **Civic Winter Desilting:** Switchable **Civic Planner** persona highlighting priority winter desilting windows, stormwater inlet clearance, lake shoreline hyacinth monitoring, and the Top 15 discovered seasonal expansion hotspots before pre-monsoon showers arrive.

---

## Architecture Flow

```text
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ Scheduled & Resilient Control Plane (AWS us-west-2)                     │
  │                                                                         │
  │  EventBridge Rule (MonthlyWinterRefreshRule · cron(0 2 1 * ? *))       │
  │     │  payload: {"city":"bengaluru"}                                    │
  │     ├──(delivery failure)──▶ SQS Dead-Letter Queue                      │
  │     │                        (PipelineFailureQueue · 14-day retention)  │
  │     ▼                                                                   │
  │  AWS Step Functions (WaterAtlasStateMachine)                            │
  │     │  ├─ PlanManifest: STAC Planner (Earth Search v1 -> S3 Claim-Check)│
  │     │  ├─ ProcessScenesMap: Distributed Map (50x Express Concurrency)   │
  │     │  │     • SCL Predicate Pushdown (skips cloudy scenes pre-read)    │
  │     │  │     • nodata=0 masked before scale=0.0001 / offset=-0.1        │
  │     │  │     • 2-px cloud dilation for SCL=3 shadow masking             │
  │     │  │     • MNDWI > 0.0 & NDWI > -0.1 + 8-connected despeckling      │
  │     │  └─ ReduceAndPublish: Commutative Monoid Reducer                  │
  │     │        • 12-band tiled DEFLATE Master COG (master_atlas.tif)      │
  │     │        • 5 EPSG:3857 PNG overlays (de-noised >= +12% surge ramp)  │
  │     │        • Top 15 hotspots & 5-point calibration checks             │
  │     ▼                                                                   │
  │  Atomic DynamoDB MVCC Snapshot Swap (CITY#bengaluru / ACTIVE)           │
  │                                                                         │
  │  CloudWatch Alarms:                                                     │
  │     • PipelineFailedAlarm (ExecutionsFailed >= 1 in 5 min)              │
  │     • ServeApiErrorsAlarm (ServeApiFunction Errors >= 5 in 5 min)       │
  └───────────────────────────────┬─────────────────────────────────────────┘
                                  │
         ┌────────────────────────┴────────────────────────┐
         ▼                                                 ▼
  Serve Plane HTTP API v2                         AI Hydrologist & Voice Plane
  (GET /v1/health, /v1/atlas, /v1/query, /v1/runs) (POST /v1/explain)
   • Private /vsis3/ 256×256 COG byte-range reads   • Amazon Bedrock Nova Lite
   • 30s MVCC pointer + open COG handle cache       • Amazon Polly Kajal (EN/HI)
   • SigV4 presigned private S3 overlay URLs        • Per-run_id S3 brief & MP3 cache
         │                                                 │
         └────────────────────────┬────────────────────────┘
                                  ▼
         Frontend Web App (React 19 + TypeScript + MapLibre GL)
          • Hosted on AWS Amplify / S3 + CloudFront
          • 24-locality search, RGB Curtain Swipe, Winter Decision UX & .txt Memo
```

---

## Verified Live AWS Benchmarks (`us-west-2`)

| Stage / Metric | Verified Result |
| :--- | :--- |
| **Active MVCC Run ID** | `bengaluru-20261219-123230` (`COMPLETED`) |
| **Distributed Batch Scan** | **83** scenes planned (**68** processed, **15** cloudy) · **43.70 GB** Sentinel-2 L2A scanned in **27.1s** wall-clock |
| **Distributed Map Concurrency** | **50x** parallel Step Functions workers (**99.1s** worker-sec · **1.19s** mean worker) · **0** failures |
| **SCL Predicate Pushdown** | **45** spectral bands skipped before reading reflectance COGs (**54% I/O eliminated**) |
| **Serve Plane (`/v1/query`)** | **11–44 ms** warm Master COG byte-range queries via private `/vsis3/` |
| **AI + Voice Brief (`/v1/explain`)** | **58–62 ms** cached Amazon Bedrock Nova Lite + Polly Kajal EN/HI briefs |
| **FinOps Unit Economics** | **~$0.08 / City Refresh** · **~$0.002 / 1K Pin Reads** · **$0 Repeat AI/Voice** |

---

## Remote-Sensing Physics & Statistical Guarantees

- **Source:** Sentinel-2 Collection 1 Level-2A (`sentinel-2-c1-l2a`) via Earth Search v1 (`https://earth-search.aws.element84.com/v1`).
- **Radiometric Scaling (post-Jan 2022 baseline):** `nodata = 0` is masked **before** applying `scale = 0.0001` and `offset = -0.1`.
- **Cloud & Shadow Masking:** Excludes `SCL` classes `0` (nodata), `1` (saturated), `8` (medium cloud), `9` (high cloud), and `10` (thin cirrus); excludes `3` (cloud shadow) only within a 2-pixel dilation of clouds (`8, 9, 10`) to preserve dark permanent water.
- **Water Classification & Despeckling:** `MNDWI > 0.0` and `NDWI > -0.1`, filtered with 8-connected component labeling (`min_blob_pixels = 8`).
- **Confidence Intervals:** All frequency estimates report 95% Wilson score intervals (`z = 1.96`), returning `(0.0, 0.0, 0.0)` when `valid_count == 0`.
- **De-noised Seasonal Surge Overlay:** Pixels with `seasonal_delta < 0.12`, `monsoon_water_count < 2`, or `monsoon_valid_count < 2` render transparently (`alpha = 0`), while genuine surge (`>= 0.12`) ramps smoothly across cyan (`0.12–0.25`), warm amber (`0.25–0.45`), and crimson/coral (`>= 0.45`).

---

## Repository Layout

- `backend/core/` — Canonical `EPSG:32643` 20m grid, STAC manifest builder, radiometric & SCL physics, worker logic
- `backend/lambdas/` — Planner, Raster Worker, Monoid Reducer/Publisher, `/vsis3/` Serve API, Bedrock + Polly Explain API
- `statemachine/water_atlas.asl.json` — Step Functions Distributed Map definition
- `template.yaml` & `samconfig.toml` — AWS SAM infrastructure (`us-west-2`, container Lambdas, HTTP API v2, DynamoDB, private S3, EventBridge schedule, SQS DLQ, CloudWatch Alarms)
- `frontend/` — React 19 + TypeScript + Tailwind CSS v4 + MapLibre GL interactive atlas UI
- `customHttp.yml` & `frontend/customHttp.yml` — AWS Amplify Hosting HTTP security headers (`HSTS`, `CSP`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`)
- `docs/screenshots/` — Verified `1440×900` production screenshots of Atlas, Curtain Swipe, and System X-Ray Modal
- `.github/workflows/ci.yml` — GitHub Actions CI running Ruff, Pytest, Vitest, TypeScript check, and Vite build
- `tests/` — Pytest suite covering physics, grid/worker logic, batch pipeline, serve API, and explain API

---

## Local Development & Verification

### Backend (Python 3.12 + `uv`)

```bash
uv sync
uv run pytest -v
uv run ruff check .
```

### Frontend (React + Vite + Vitest)

```bash
cd frontend
npm ci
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

---

## AI Coding Tools Disclosure (Winter Hacks Rule 03)

In accordance with Winter Hacks Rule 03, the following AI coding tools were used during development of ZameenTime Water Atlas:

- **Claude Code**, **Google Antigravity**, and **Gemini** — used for architecture iteration, code implementation, AWS SAM IaC authoring, frontend UI scaffolding, and test authoring.
- All remote-sensing physics equations, IAM least-privilege policies, statistical calculations, and AWS `us-west-2` benchmark outputs were independently verified through automated tests (`pytest`, `vitest`, `sam validate --lint`) and live cloud runs.
