# ZameenTime: Water Atlas

[![ZameenTime CI](https://github.com/Anshulkaocde123/zameentime/actions/workflows/ci.yml/badge.svg)](https://github.com/Anshulkaocde123/zameentime/actions/workflows/ci.yml)
[![Live App](https://img.shields.io/badge/Live_App-zameentime.amplify.app-10B981?style=flat-square)](https://zameentime.amplify.app/)
[![Live API Health](https://img.shields.io/badge/API_Health-us--west--2_OK-38BDF8?style=flat-square)](https://d7ookb0yx6.execute-api.us-west-2.amazonaws.com/v1/health)

**December's dry-season blindspot: expose 4-year monsoon flood risk on any 20m Bengaluru plot before signing a winter lease or starting pre-monsoon drain desilting.**

- **Live App:** https://zameentime.amplify.app/
- **Live API Health:** https://d7ookb0yx6.execute-api.us-west-2.amazonaws.com/v1/health

> ### 30-Second Judge TL;DR
> - **The December Blindspot:** Every December—Bengaluru's dry winter peak—lake fringes, encroached rajakaluves, and low-lying ORR basements look bone-dry during property walkthroughs and municipal planning. ZameenTime surfaces **4 years (2023–2026) of Sentinel-2 L2A monsoon vs. dry-season evidence** on every 20m cell (`EPSG:32643`).
> - **What's Different:** Instead of serving static PDF maps or hallucinating LLM guesses, ZameenTime precomputes an associative **Commutative Monoid** across 68 valid satellite passes into a single **12-band Cloud-Optimized GeoTIFF (COG)** using **SCL predicate pushdown**, serves `O(1)` `/vsis3/` 256×256 byte-range pin queries in milliseconds, and grounds **Amazon Bedrock Nova Lite + Amazon Polly Kajal (EN/HI)** strictly in verified COG pixels with 95% Wilson confidence intervals.
> - **Verified AWS Numbers (`us-west-2`, Run `bengaluru-20261219-123230`):** **43.70 GB** Sentinel-2 L2A scanned in **27.1s** wall-clock across **50× Step Functions Distributed Map** workers (**0** failures), **45** cloudy spectral bands skipped (**54% I/O eliminated**), **19.05 ms** `ServeApiFunction` p50, **~$0.08 / City Refresh**, **~$0.002 / 1K Pin Reads**.

---

## Live Production Visuals (`1440×900`)

### 1. Winter Flood Risk Atlas & Progressive Pin Inspector
![ZameenTime Bengaluru Flood Risk Atlas](docs/screenshots/01-flood-risk-atlas.png)

### 2. True-Color Dry (Apr 2025) vs. Monsoon (Oct 2026) Curtain Swipe
![Dry vs Monsoon Satellite Curtain Swipe](docs/screenshots/02-curtain-satellite-swipe.png)

### 3. System X-Ray · Live AWS Batch, FinOps & 5-Point Ground-Truth Telemetry
![System X-Ray AWS Telemetry Modal](docs/screenshots/03-system-xray-modal.png)

---

## AWS Reference Architecture (`us-west-2`)

```mermaid
flowchart TB
  subgraph BatchPlane["Batch Compute Plane (Monthly Winter Refresh & MVCC Publisher)"]
    EB["EventBridge Rule (cron 0 2 1 * ? *)"] -->|delivery failure| DLQ["SQS DLQ (PipelineFailureQueue · 14d)"]
    EB -->|city: bengaluru| SFN["AWS Step Functions (WaterAtlasStateMachine)"]
    SFN --> PLAN["PlannerFunction (Earth Search v1 STAC -> S3 Claim-Check)"]
    PLAN --> MAP["50x Express Distributed Map (ProcessScenesMap)"]
    MAP --> WORKER["RasterWorkerFunction (SCL Pushdown · 2px Shadow Dilation · MNDWI & NDWI)"]
    WORKER --> REDUCE["ReducerFunction (Monoid Reduction · MVCC Quality Gate)"]
    REDUCE --> COG["Private S3 (12-Band Master COG + 5 EPSG:3857 Overlays)"]
    REDUCE --> DDB["DynamoDB (Atomic ACTIVE_RUN Pointer Swap)"]
  end

  subgraph ServePlane["Real-Time Serve & AI Plane (Sub-50ms Reads & Grounded Voice)"]
    AMP["AWS Amplify Gen 3 Hosting (React 19 + MapLibre GL)"] -->|HTTPS + Allowlisted CORS| APIGW["API Gateway HTTP API v2 (Edge Throttling)"]
    APIGW -->|"GET /v1/health /atlas /query /runs"| SERVE["ServeApiFunction (/vsis3/ 256x256 COG Reads · 19ms p50)"]
    APIGW -->|"POST /v1/explain (5 burst / 2 rps)"| EXPLAIN["ExplainFunction (Deterministic Trend Rules + 60m Cache)"]
    SERVE --> COG
    SERVE --> DDB
    EXPLAIN --> SERVE
    EXPLAIN --> BEDROCK["Amazon Bedrock (Nova Lite EN/HI Briefs)"]
    EXPLAIN --> POLLY["Amazon Polly (Kajal Neural MP3)"]
    EXPLAIN --> S3CACHE["S3 Memo Cache (Per-run_id + 60m Block Key)"]
    SERVE -.-> OBS["CloudWatch Alarms + SNS Ops Topic + AWS X-Ray"]
    EXPLAIN -.-> OBS
    SFN -.-> OBS
  end
```

---

## AWS Well-Architected 6-Pillar Alignment

| Pillar | Implementation in ZameenTime Water Atlas |
| :--- | :--- |
| **Operational Excellence** | End-to-end AWS SAM IaC (`template.yaml`), GitHub Actions CI (`ruff`, `pytest`, `vitest`, `tsc`, `vite build`), AWS X-Ray active tracing across Step Functions & Lambdas, CloudWatch Alarms (`PipelineFailedAlarm`, `ServeApiErrorsAlarm`) wired to SNS, and live DynamoDB telemetry surfaced in the UI **System X-Ray** modal. |
| **Security** | Least-privilege per-function IAM roles (`ExplainFunction` restricted to Bedrock/Polly/S3 brief cache without direct raster COG mutations), private S3 bucket with `BlockPublicAccess` and SigV4 presigned URLs (`3600s` briefs / `21600s` overlays), allowlisted HTTP API v2 CORS (`Vary: Origin`, never `*`), `X-Content-Type-Options: nosniff`, sanitized `400` JSON responses, and Amplify `customHttp.yml` security headers (`HSTS`, `CSP`, `X-Frame-Options: DENY`). |
| **Reliability** | EventBridge dead-letter queue (`PipelineFailureQueue`, 14-day retention), **MVCC Quality Gate** in `ReducerFunction` (aborts `ACTIVE_RUN` pointer swap if processed scenes or failures regress), single-retry `/vsis3/` COG handle recovery on `RasterioIOError`, and API Gateway route throttling (`25/10` default, `5/2` on `POST /v1/explain`) yielding clean `429` backpressure with zero Lambda errors. |
| **Performance Efficiency** | **50× Step Functions Distributed Map** scans 43.70 GB in 27.1s; **SCL predicate pushdown** skips 45 cloudy bands pre-read (**54% I/O saved**); warm 30s MVCC pointer cache + persistent open `/vsis3/` GDAL handle serves `ServeApiFunction` at **19.05 ms p50**; 60m neighborhood S3 memoization serves cached bilingual AI briefs without re-invoking Bedrock or Polly. |
| **Cost Optimization** | **~$0.08 / City Refresh** (serverless Express Map + early cloudy-scene skip), **~$0.002 / 1K Pin Reads** (`O(1)` 256×256 COG byte-range requests via `/vsis3/`, zero always-on EC2/RDS/tile servers), and **$0 Repeat AI/Voice** via deterministic `run_id` + 60m block cache keys in S3. |
| **Sustainability** | Zero idle compute (100% scale-to-zero Lambdas + DynamoDB on-demand + Step Functions), S3 claim-check manifest keeps Step Functions payloads `<2 KB`, and SCL cloud pre-filtering eliminates 54% of redundant satellite spectral band transfers and decompression cycles. |

---

## Verified Live AWS Benchmarks (`us-west-2`)

| Stage / Metric | Verified Result |
| :--- | :--- |
| **Active MVCC Run ID** | `bengaluru-20261219-123230` (`COMPLETED`) |
| **Distributed Batch Scan** | **83** scenes planned (**68** processed, **15** cloudy) · **43.70 GB** Sentinel-2 L2A scanned in **27.1s** wall-clock |
| **Distributed Map Concurrency** | **50×** parallel Step Functions workers (**99.1s** worker-sec · **1.19s** mean worker) · **0** failures |
| **SCL Predicate Pushdown** | **45** spectral bands skipped before reading reflectance COGs (**54% I/O eliminated**) |
| **Serve Plane (`ServeApiFunction`)** | **19.05 ms** Lambda p50 (**11–44 ms** warm `/vsis3/` 256×256 COG byte-range queries) |
| **AI + Voice Brief (`ExplainFunction`)** | **71.66 ms** Lambda p50 (**53–127 ms** warm S3 cache hit for Bedrock Nova Lite + Polly Kajal EN/HI) |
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

## Engineering Trade-Offs & Production Scale-Up Roadmap

1. **Optical Sentinel-2 (20m True-Color Proof) vs. Sentinel-1 SAR Radar Fusion (v2):**
   - *Current Trade-Off:* Optical Sentinel-2 L2A provides native 20m water indices alongside human-verifiable RGB imagery (`Apr 2025` dry vs. `Oct 2026` monsoon curtain swipe), at the cost of skipping heavy cloud cover and disclosing temporary vegetation/hyacinth masking on eutrophic lakes (Bellandur/Varthur).
   - *v2 Scale-Up:* Fuse C-band **Sentinel-1 GRD SAR** (`VV/VH` backscatter) into the monoid reducer to penetrate dense monsoon cloud decks and floating hyacinth canopies for all-weather flood detection.
2. **Route-Level API Gateway Edge Throttling vs. Per-IP AWS WAF + Cognito (v2):**
   - *Current Trade-Off:* HTTP API v2 route throttling (`25/10` default, `5/2` on `POST /v1/explain`) gives zero-cost DDoS/cost-spike protection for public hackathon traffic without user login friction.
   - *v2 Scale-Up:* Place CloudFront + **AWS WAF** rate-based IP rules (`100 req / 5 min / IP`) in front of API Gateway and add optional **Amazon Cognito** tiers for municipal planner bulk-parcel exports.
3. **Splitting Lightweight `ExplainFunction` Cache Lookup from Heavy GDAL/Rasterio Container Image (v2):**
   - *Current Trade-Off:* Both `ServeApiFunction` and `ExplainFunction` share one `1024 MB` Python/GDAL container image for single-Dockerfile operational simplicity, which adds `~1.2–1.9s` cold-start init latency when `ExplainFunction` scales from zero.
   - *v2 Scale-Up:* Split `ExplainFunction` into a slim `~15 MB` Python Zip/Arm64 Lambda (calling `/v1/query` or reading DynamoDB + S3 memo cache directly without GDAL) to keep cached brief cold starts under `150 ms`.
4. **Single-Config Multi-City Expansion (Mumbai, Chennai, Delhi):**
   - *Current Architecture:* `BENGALURU_GRID` (`EPSG:32643`) and DynamoDB partition keys (`CITY#<city>`) already isolate every city's STAC manifest, Master COG, overlays, hotspots, and S3 brief cache cleanly.
   - *v2 Scale-Up:* Parameterize a city registry (`{city, bbox, utm_epsg, calibration_points}`) so EventBridge triggers parallel monthly refreshes across **Mumbai**, **Chennai**, and **Delhi** with zero code changes to the pipeline or serve API.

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
