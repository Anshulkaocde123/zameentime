# ZameenTime: Water Atlas — Batch 9A Read-Only Brutal Production Audit

- **Audit Timestamp:** 2026-12-20T00:50–01:00 IST (`2026-12-19T19:20–19:30Z`)
- **Live Frontend (`LIVE_APP_URL`):** `https://zameentime.amplify.app/` (AWS Amplify + CloudFront `BOM78-P8`, bundle `index-DkGKC6oA.js` / `index-BiyGh6kh.css`)
- **Live Backend (`LIVE_API_URL`):** `https://d7ookb0yx6.execute-api.us-west-2.amazonaws.com` (`us-west-2`, stack `zameentime-atlas`, active MVCC run `bengaluru-20261219-123230`)
- **Temporary Audit Harness & Screenshots:** `/tmp/zameentime_audit/run_audit.mjs`, `/tmp/zameentime_audit/supplemental.mjs`, `/tmp/zameentime_audit/screenshots/`
- **Read-Only Compliance:** Zero modifications to `frontend/src/`, `backend/`, or `template.yaml`.

---

## Executive Summary

**Overall Verdict: Core satellite hydrology & AWS API resilience are solid, but Mobile (`375×812`) is severely broken (`P0`), Desktop/Laptop (`1440×900` & `1280×720`) has a visible bottom HUD collision (`P0`), and live cached AI briefs contain factual 4-year trend hallucinations + cold-start latency spikes (`P1`).**

| Audit Area | Result | Critical Finding |
| :--- | :--- | :--- |
| **Desktop E2E (`1440×900` & `1280×720`)** | **FAIL (Layout)** | Bottom-Left `MapDock` collides with bottom-center Onboarding Pill (`2,794 px²` overlap at `1440`, `5,354 px²` overlap at `1280` + `198 px²` overlap with `PinInspector`). Also `/favicon.ico` returns HTTP `404`. |
| **Mobile (`375×812`)** | **FAIL (`P0` Broken)** | Open `PinInspector` covers `95%` of screen (`38,073 px²` over Search Card, `11,833 px²` over Mode Switch, intercepts clicks). `AWS X-Ray` button overlaps Search Card (`5,112 px²`). Collapsed `< Water Report` blocks Search `<input>` (`4,940 px²`). `MapDock` overlaps Onboarding Pill (`5,660 px²`) and MapLibre zoom-out button (`202 px²`). |
| **Accessibility (`axe-core` & Keyboard)** | **FAIL (`P1`)** | 2 serious violations (`label-content-name-mismatch` on MapLibre `#01..#15` marker buttons; `scrollable-region-focusable` on `SystemXRayModal`), 1 moderate (`region`), missing modal focus trap (`Tab` escapes `SystemXRayModal` onto background map/HUD), and 1 sub-AA SVG contrast ratio (`4.48:1`). |
| **AI Brief SLA & Factuality** | **FAIL (`P1`)** | Cold start on `ExplainFunction` pushed cached Bellandur `hi` brief to `780.93 ms` server / `3,263 ms` client (`>300ms`). Cached Ulsoor `hi` brief hallucinates an "increasing trend" and future increase despite `100%` flat `2023–2026` data; Indiranagar `en` falsely claims a "slight increase". |
| **Adversarial API Fuzzing & Throttling** | **PASS (with `P2` note)** | `0` HTTP 500s and `0` stack traces across 12 fuzz payloads (`0,0`, `999,999`, `abc`, XSS, `lang=fr`, `{}`, malformed JSON). 12-request concurrent burst to `POST /v1/explain` cleanly throttled `4/12` with HTTP `429` (`8` HTTP `200`). |
| **Static Security Sanitizers** | **FAIL (`P1` Ruff)** | `uv run ruff check --select S,B backend/` exited `1` with **3 `S110` errors** (`try-except-pass`) in `backend/lambdas/_query_core.py`. `npm audit --omit=dev` passed (`0` vulnerabilities). |
| **AWS Post-Audit Forensics** | **PASS** | `0` Lambda errors/tracebacks/timeouts (`ServeApiFunction` p50 `19.05 ms`, `ExplainFunction` p50 `71.66 ms`), `0` X-Ray faults/errors/throttles, `0` SQS DLQ messages, both CloudWatch alarms `OK`. |

---

## Ranked Defect List

### `P0` Blockers

1. **Mobile (`375×812`) Unusable Layout & Click Interception** (`frontend/src/App.tsx`, `PinInspector.tsx`, `MapDock.tsx`, `CurtainSwipeLayer.tsx`)
   - **Default open `PinInspector` (`top-16 bottom-4 right-4 max-w-[calc(100vw-2rem)]`, `[16, 64] -> [359, 796]`, `343×732`)** covers `95%` of the mobile screen and intercepts pointer events (`Playwright TimeoutError: <aside ...> subtree intercepts pointer events` when attempting to click `Before / After Satellite`). Overlaps: `searchCard` (`38,073 px²`), `modeSwitch` (`11,833 px²`), `mapDock` (`22,124 px²`), `onboardingPill` (`10,976 px²`), `mapZoomControls` (`1,860 px²`).
   - **Top-Right `AWS X-Ray` pill (`[188.6, 16] -> [359, 46]`) overlaps Top-Left `searchCard` (`[16, 16] -> [359, 175]`)** by **`5,112 px²`**, obscuring `"Bengaluru Winter Flood Check"`.
   - **Collapsed `< Water Report` toggle (`[213.7, 64] -> [359, 98]`) overlaps `searchCard`** by **`4,940 px²`**, sitting directly on top of the Locality Search `<input>`.
   - **Bottom `MapDock` (`[16, 731.5] -> [359, 796]`) wraps to 2 rows (`64.5px` height)**, overlapping **`onboardingPill` (`[16, 716] -> [359, 748]`, `5,660 px²`)** and **MapLibre `mapZoomControls` (`[16, 678] -> [47, 738]`, `202 px²`)**, leaving the `-` zoom button and onboarding pill unusable.
   - **Swipe Mode badges collide on `<1024px` viewports**: `Dry Season · Apr 2025` (`top-[184px] left-4`, `[16, 184] -> [183, 214]`) spawns directly atop `modeSwitch` (`top-[184px] left-4 lg:top-4`, `[16, 184] -> [327.4, 222]`), and `Monsoon · Oct 2026` (`[204.2, 64] -> [359, 94]`) sits under `pinInspector`/`pinCollapsedBtn`.
   - *Evidence:* `/tmp/zameentime_audit/screenshots/06_mobile_375.png`, `/tmp/zameentime_audit/screenshots/06b_mobile_375_collapsed.png`.

2. **Desktop (`1440×900`) & 13" Laptop (`1280×720`) Bottom HUD Collision** (`frontend/src/App.tsx:418`, `frontend/src/components/MapDock.tsx:80`)
   - At `xl` (`>= 1280px`), `onboardingPill` moves to `xl:bottom-4 left-1/2 -translate-x-1/2`, directly colliding with `MapDock` (`bottom-4 left-4`, `right: 549.1px`):
     - **`1440×900`:** `mapDock` (`[16, 844] -> [549.1, 884]`) overlaps `onboardingPill` (`[461.8, 852] -> [978.2, 884]`) by **`2,794 px²`** (`87.3px` horizontal overlap, hiding `"Click anywh"`).
     - **`1280×720`:** `mapDock` (`[16, 664] -> [549.1, 704]`) overlaps `onboardingPill` (`[381.8, 672] -> [898.2, 704]`) by **`5,354 px²`** (`167.3px` horizontal overlap), **AND** `onboardingPill` right edge (`898.2`) overlaps `pinInspector` left edge (`892`) by **`198 px²`**.
   - Also independently flagged by `axe-core` (`elmPartiallyObscuring` on `MapDock` `15 Flood Zones` button).
   - *Evidence:* `/tmp/zameentime_audit/screenshots/01_initial_1440.png`, `/tmp/zameentime_audit/screenshots/01_initial_1280.png`.

---

### `P1` High

3. **Cached AI Brief Latency Exceeds `<300ms` on Cold Start & Ulsoor Warm Read** (`backend/lambdas/explain_api.py`, `frontend/src/components/SystemXRayModal.tsx:56`)
   - On `1440×900` Phase 1g (Bellandur `hi`, `cache_hit: true`), `ExplainFunction` returned `server_total_ms = 780.93 ms` (`3,263 ms` client round-trip) because the container Lambda suffered a `1,781.56 ms` cold start (`Init Duration`) plus `781.46 ms` execution. Across 26 `ExplainFunction` invocations, 5 cold starts occurred (`Init Duration: 1,224.7–1,908.2 ms`).
   - Even on a warm container during Phase 3c, Ulsoor `en` (`cache_hit: true`) returned `server_total_ms = 335.25 ms` (exceeding `300 ms`). Warm Bellandur `hi` returned `53.2–117.26 ms`.
   - `SystemXRayModal.tsx:56` hardcodes `"~60ms cache hit"`, which misrepresents cold and uncached/S3-chained `total_ms` latencies.

4. **AI Brief Factual Trend Hallucinations & Uncalibrated Hindi Copy** (`backend/lambdas/explain_api.py` + cached S3 briefs in `runs/bengaluru-20261219-123230/briefs/`)
   - **Ulsoor `hi` (`b147_74_hi.json`):** COG pixel telemetry is flat `100%` across all 4 years (`2023: 6/6, 2024: 7/7, 2025: 4/4, 2026: 9/9`), yet the cached Hindi brief states *"साल 2023 से 2026 तक मानसून में पानी की उपस्थिति में वृद्धि का रुझान है"* ("increasing trend") and *"आने वाले सालों में पानी की उपस्थिति में वृद्धि हो सकती है"* ("may increase in coming years") — **false trend and ungrounded future forecast**.
   - **Indiranagar `en` & `hi` (`b153_111_{en,hi}.json`):** COG yearly monsoon is `2023: 0% (0/5), 2024: 20% (1/5), 2025: 0% (0/3), 2026: 0% (0/6)`. The EN brief falsely says *"yearly monsoon trend from 2023 to 2026 shows a slight increase"* and leaks internal grid coords in the headline (`"Bengaluru Pixel 460x335 Water Frequency Analysis"`). The HI brief recommends *"नियमित हवाई सर्वेक्षण"* ("regular aerial surveys") for a dry neighborhood plot.
   - **Bellandur `hi` (`b229_162_hi.json`):** Uses the exact same generic headline (`"बेंगलुरु में 20 मीटर सेंटिनल-2 पिक्सल का विश्लेषण"`) as Ulsoor `hi`, and omits dry-season `0%`, `hotspot-09` (`0.17 km`), and optical vegetation/hyacinth masking context.
   - **Varthur `hi` (`b207_295_hi.json`):** Uses inconsistent loanword spelling (`"मॉनसून"` vs `"मानसून"` in the other 3 locations) and prints unrounded 4-decimal distance (`"0.3775 किमी"`).

5. **`axe-core` Serious Accessibility Violations & Missing Dialog Focus Trap** (`frontend/src/components/AtlasMap.tsx`, `CurtainSwipeLayer.tsx`, `SystemXRayModal.tsx`, `utils/mapMarkers.ts`)
   - **`label-content-name-mismatch` (Serious, `axe-core`):** MapLibre GL injects `aria-label="Map marker"` onto all 15 custom hotspot rank `<button>` elements (`#01`..`#15`), overriding their visible text `#01`..`#15` so accessible name (`"Map marker"`) does not include visible text (`4` visible flagged nodes on default/evidence/xray scans).
   - **`scrollable-region-focusable` (Serious, `axe-core`):** `SystemXRayModal` scrollable container (`.zt-scroll.min-h-0.flex-1.overflow-y-auto`, `scrollHeight: 808 > clientHeight: 577/739`) lacks `tabIndex={0}` and contains zero focusable elements, blocking keyboard-only scrolling.
   - **Missing Modal Focus Trap (`SystemXRayModal.tsx`):** When `SystemXRayModal` (`role="dialog" aria-modal="true"`) opens, focus is not moved into the dialog and pressing `Tab` immediately escapes into background elements (`Layers`, `15 Flood Zones`, `Dismiss onboarding hint`, `Collapse right inspector`, `Renting / Buying`, `City Planner` — `0/6` Tab presses stayed inside modal).

6. **Static Security Linter Failure (`Ruff S110`)** (`backend/lambdas/_query_core.py:103, 318, 349`)
   - `uv run ruff check --select S,B backend/` **exited with code 1** due to **3 `S110` violations** (`try`-`except`-`pass` silently swallowing exceptions on `ds.close()` / `old_ds.close()` in `clear_caches`, `get_or_open_cog`, and `evict_cog`).

7. **Missing HTTP Security Headers & Wildcard CORS** (`LIVE_APP_URL` Amplify/CloudFront, `template.yaml:316`, `serve_api.py:60`, `explain_api.py:64`)
   - `https://zameentime.amplify.app/` includes `strict-transport-security: max-age=47304000` and `x-content-type-options: nosniff`, **but lacks `content-security-policy`, `x-frame-options`, `referrer-policy`, and `permissions-policy`**.
   - `LIVE_API_URL` sets `access-control-allow-origin: *` on all routes (API Gateway `CorsConfiguration` and Lambda handlers) and lacks `x-content-type-options: nosniff`.

---

### `P2` Polish

8. **HTTP `404` Console Error on `/favicon.ico`** (`frontend/index.html`)
   - Initial desktop load triggers `[error] Failed to load resource: the server responded with a status of 404 ()` for `https://zameentime.amplify.app/favicon.ico` because no favicon link or asset exists.
9. **Moderate `axe-core` Landmark (`region`) & Incomplete `aria-prohibited-attr` Issues** (`App.tsx`, `AtlasMap.tsx:450`, `MapDock.tsx:79,248`)
   - `axe-core` flags **`region` (Moderate)** on the map wrapper and `MapDock` (`fixed bottom-4 left-4`) for not being contained inside landmark elements (`<main>`, `<aside>`, `<nav>`).
   - `aria-prohibited-attr` flagged `3` `<div>` elements carrying `aria-label` without an explicit `role` (`.maplibregl-map` / `AtlasMap` div, `MapDock` root `<div>`, and `Flood map legend` `<div>`).
10. **DOM Tab Order & `<audio>` Focus Ring** (`App.tsx:297`, `PinInspector.tsx:425`)
    - `<AtlasMap>` precedes `<section>` Search Card and `<PinInspector>` in DOM order, forcing keyboard users through `<canvas>` + all 15 map badges + zoom buttons before reaching Search or Inspector controls.
    - Native `<audio controls>` element returned `outlineStyle: "none", boxShadow: "none"` on Chromium Tab sub-controls (`hasVisibleRingOrOutline: false` on 5 tab stops inside the player).
11. **Swipe Mode Legend Cognitive Mismatch** (`MapDock.tsx:246-262`)
    - In `Before / After Satellite` swipe mode (`04_satellite_swipe.png`), `MapDock` continues rendering `Moderate / High Surge / Permanent Water` dots even though thematic overlays are hidden.
12. **Typography Wrapping, Truncation & Sub-AA SVG Axis Contrast** (`PinInspector.tsx:143-179, 336, 867-878, 926`)
    - In `02_evidence_expanded.png`, `2023–2026 Monsoon Trajectory` (`33px`), `Water / Valid` (`30px`), `Likely Range (95% Wilson CI)` (`33px`), and `HIGH CONFIDENCE` (`34.5px`) wrap onto 2 lines; `Active Run ID` truncates (`bengaluru-20261219-12...`); and `Amazon Bedrock Nova Lite + Polly Kajal Ne...` truncates in the AI Voice Brief header.
    - SVG Y-axis tick text (`rgba(156,163,175,0.75)` over `#12151A`, effective `#787E89`) computes to **`4.48:1`** contrast ratio (below WCAG AA `4.5:1` for `8.5px` text).
13. **Raw XSS Input Echoed in `400` Error JSON & Static FinOps Economics** (`serve_api.py:277`, `explain_api.py:176`, `SystemXRayModal.tsx:38-59`)
    - Invalid `city=<script>alert(1)</script>` echoes raw `<script>alert(1)</script>` inside JSON (`Content-Type: application/json`, so non-executable in browser, though rejecting/sanitizing is cleaner).
    - `SystemXRayModal` renders `FINOPS_ECONOMICS` from hardcoded constants (`"27.1s"`, `"54% I/O Eliminated"`, `"~60ms cache hit"`) rather than deriving values from `/v1/runs`.
14. **X-Ray Summary `Duration: 76.7s` Aggregation Outlier** (`1-6b26d932-417062a00accce243f14a268`)
    - `aws xray get-trace-summaries` reported one outlier trace with summary `Duration: 76,719 ms`, whereas `batch-get-traces` confirmed the actual `ServeApiFunction` Lambda segment was `904.3 ms` (`Init: 1482.9 ms`), matching CloudWatch max `904.28 ms`.

---

## Detailed Phase-by-Phase Evidence

### Phase 1 — Playwright Human E2E, Console/Network & Layout Collision Audit

#### Console, Page Errors, and Network Status
- **Page Errors (`pageerror`):** `0` across `1440×900`, `1280×720`, and `375×812`.
- **Console Errors:** `1` on `1440×900` initial load — `[error] Failed to load resource: the server responded with a status of 404 ()` at `https://zameentime.amplify.app/favicon.ico`. `0` warnings.
- **HTTP `>=400` Responses:** `0` API or S3 overlay/audio 4xx/5xx errors during E2E flows.
- **Aborted Requests (`net::ERR_ABORTED`):** MapLibre tile requests aborted mid-flyTo during rapid chip/search transitions (`server.arcgisonline.com/...`), plus `<audio>` preload abort on context close — normal MapLibre cancellation behavior.
- **Overlay PNGs (HTTP `200`):** All 5 presigned S3 overlays loaded `200` (`seasonal_expansion.png`, `permanent_water.png`, `insufficient_data.png`, `rgb_dry_best.png`, `rgb_monsoon_best.png`).

#### Layout `getBoundingClientRect()` & Collision Matrix

| Viewport | Element | Rect (`left, top → right, bottom`) | Size (`w × h`) | Overlaps / Clipping |
| :--- | :--- | :--- | :--- | :--- |
| **`1440×900`** | `searchCard` | `16, 16 → 364, 175` | `348 × 159` | None |
| **`1440×900`** | `modeSwitch` | `564.3, 16 → 875.7, 54` | `311.4 × 38` | None |
| **`1440×900`** | `xrayBtn` | `1239.2, 16 → 1424, 46` | `184.8 × 30` | None |
| **`1440×900`** | `pinInspector` | `1052, 64 → 1424, 884` | `372 × 820` | None |
| **`1440×900`** | `mapDock` | `16, 844 → 549.1, 884` | `533.1 × 40` | **Overlaps `onboardingPill` (`2,794 px²`)** |
| **`1440×900`** | `onboardingPill` | `461.8, 852 → 978.2, 884` | `516.5 × 32` | **Overlaps `mapDock` (`2,794 px²`)** |
| **`1280×720`** | `searchCard` | `16, 16 → 364, 175` | `348 × 159` | None |
| **`1280×720`** | `modeSwitch` | `484.3, 16 → 795.7, 54` | `311.4 × 38` | None |
| **`1280×720`** | `xrayBtn` | `1093.6, 16 → 1264, 46` | `170.4 × 30` | None |
| **`1280×720`** | `pinInspector` | `892, 64 → 1264, 704` | `372 × 640` | **Overlaps `onboardingPill` (`198 px²`)** |
| **`1280×720`** | `mapDock` | `16, 664 → 549.1, 704` | `533.1 × 40` | **Overlaps `onboardingPill` (`5,354 px²`)** |
| **`1280×720`** | `onboardingPill` | `381.8, 672 → 898.2, 704` | `516.5 × 32` | **Overlaps `mapDock` (`5,354 px²`) & `pinInspector` (`198 px²`)** |
| **`375×812`** | `searchCard` | `16, 16 → 359, 175` | `343 × 159` | **Overlaps `xrayBtn` (`5,112 px²`), `pinInspector` (`38,073 px²`), `pinCollapsedBtn` (`4,940 px²`)** |
| **`375×812`** | `modeSwitch` | `16, 184 → 327.4, 222` | `311.4 × 38` | **Overlaps `pinInspector` (`11,833 px²`) & `Dry Season` swipe badge** |
| **`375×812`** | `xrayBtn` | `188.6, 16 → 359, 46` | `170.4 × 30` | **Overlaps `searchCard` (`5,112 px²`)** |
| **`375×812`** | `pinInspector` | `16, 64 → 359, 796` | `343 × 732` | **Overlaps `searchCard`, `modeSwitch`, `mapDock`, `onboardingPill`, `mapZoomControls`** |
| **`375×812`** | `mapDock` | `16, 731.5 → 359, 796` | `343 × 64.5` | **Overlaps `onboardingPill` (`5,660 px²`) & `mapZoomControls` (`202 px²`)** |
| **`375×812`** | `onboardingPill` | `16, 716 → 359, 748` | `343 × 32` | **Overlaps `mapDock` (`5,660 px²`) & `mapZoomControls` (`682 px²`)** |

#### Human Journey Step-by-Step Verification (`1440×900` & `1280×720`)
- **1a Initial Load:** Bellandur Lake (`12.9369°N, 77.6686°E`), verdict `"Hidden Monsoon Flood Risk"`, Dry `0%`, Monsoon `25% (+25% surge)` loaded cleanly (`01_initial_1440.png`, `01_initial_1280.png`).
- **1c Starter Chips:** Onboarding pill auto-dismissed on first click (`true -> false`). Ulsoor (`Permanent Lake / Buffer Zone`, `78% / 100%`), Indiranagar (`Consistently Dry Ground`, `0% / 5%`), and Bellandur (`Hidden Monsoon Flood Risk`, `0% / 25%`) all updated cleanly.
- **1d Locality & Coord Search:** Typing `"Varthur"` surfaced `Varthur Lake` (`33% monsoon / 18% dry`, `"Moderate Monsoon Pooling"`); pasting `"12.9369, 77.6685"` + `Enter` restored Bellandur Lake (`0% / 25%`).
- **1e Persona Toggle:** Switching `Renting / Buying` <-> `City Planner` updated headline copy immediately (`copyChanged: true`).
- **1f Evidence Accordion:** Expanded cleanly (`02_evidence_expanded.png`), 4 SVG bars (`63%` `5/8`, `0%` `0/7`, `50%` `2/4`, `0%` `0/9`), `Likely Range (95% Wilson CI)`, and optical hyacinth note all rendered with `0` horizontal overflow and `0` clipped SVG text, though 4 headers/badges wrapped onto 2 lines.
- **1g Hindi Voice Brief:**
  - `1440×900` (cold container): HTTP `200`, `cache_hit: true`, `server_total_ms: 780.93 ms` (`roundTripMs: 3,263 ms`), `<audio>` loaded (`readyState: 3`, `duration: 23.904s`, `error: null`), presigned MP3 returned HTTP `200` (`content-type: audio/mpeg`, `143,468` bytes) (`03_hindi_brief.png`).
  - `1280×720` (warm container): HTTP `200`, `cache_hit: true`, `server_total_ms: 117.26 ms` (`roundTripMs: 743 ms`, `readyState: 4`).
- **1h Curtain Satellite Swipe:** Switched cleanly to `Before / After Satellite`, `rgb_dry_best.png` and `rgb_monsoon_best.png` both HTTP `200`, dragging `[role="slider"]` moved `aria-valuenow` from `50` -> `40` (`1440`) and `50` -> `39` (`1280`). At `1440×900` and `1280×720`, `Dry Season · Apr 2025` (`16, 184 → 183, 214`) and `Monsoon · Oct 2026` (`881.2, 64 → 1036, 94` / `721.2, 64 → 876, 94`) had `0` HUD overlaps (`04_satellite_swipe.png`).
- **1i Popovers, Export Memo & Permalink:**
  - `Layers` popover (`[16, 597.5 → 304, 836]`) and `15 Flood Zones` popover (`[16, 498 → 320, 836]`) opened cleanly and closed on `Escape`.
  - `Export Memo` downloaded `zameentime-winter-brief-r688-c488.txt` (`2,686` bytes) containing coordinates, verdict, 95% Wilson CI, 2023–2026 breakdown, `hotspot-09`, Hindi AI summary, and permalink.
  - Permalink `https://zameentime.amplify.app/?lat=12.9818&lon=77.6203&mode=swipe` loaded HTTP `200` with `0` HTTP errors, hydrated `Ulsoor Lake` (`12.9819°N, 77.6202°E`), and activated `swipe` mode (`aria-pressed="true"`, `[role="slider"]` present).
- **1j AWS X-Ray Modal:** `0` top-KPI clipping (all 6 KPI cards at `top: 131, bottom: 242` inside `bodyRect`), FinOps strip (`top: 262, bottom: 383.4`) 100% visible without scrolling, `tableHorizontalOverflowPx: 0` (`05_xray_modal.png`).

---

### Phase 2 — Accessibility (`axe-core`) & Keyboard Audit

- **Violations (`critical` / `serious` / `moderate`) across all 3 views:**
  1. `label-content-name-mismatch` (**Serious**) — `.text-[9.5px]...` MapLibre hotspot marker buttons (`aria-label="Map marker"`, visible text `#01`..`#15`; `4` flagged nodes on Default, Evidence, and X-Ray scans).
  2. `scrollable-region-focusable` (**Serious**, X-Ray modal) — `.zt-scroll.min-h-0.flex-1.overflow-y-auto` (`scrollHeight: 808 > clientHeight: 739`) lacks `tabIndex={0}` and focusable descendants.
  3. `region` (**Moderate**) — `.bg-[#0A0C0F].h-full.overflow-hidden` and `div[aria-label="Map legend, layers, and flood zones dock"]` are outside ARIA landmarks.
- **`axe-core` Incomplete (Needs Review):**
  - `aria-prohibited-attr` (`3` nodes): `aria-label` on `<div>` without `role` (`.maplibregl-map`, `MapDock` root, `Flood map legend`).
  - `color-contrast` (`27`–`42` nodes): Mostly translucent floating panels over WebGL canvas (`imgNode`) plus `elmPartiallyObscuring` on `15 Flood Zones` button colliding with Onboarding Pill. Calculated SVG Y-axis tick text (`#787E89` on `#12151A`) is **`4.48:1`** (< `4.5:1`).
- **Keyboard `Tab` & Modal Focus Trap:**
  - Starting from `document.body`, `Tab` hits `<canvas aria-label="Map">`, then all 15 map badges `#01..#15`, then `Zoom in` / `Zoom out` before reaching Search or Inspector. All buttons show `box-shadow` focus rings except internal `<audio>` sub-controls (`outlineStyle: "none", boxShadow: "none"` on `5` stops).
  - **Focus Trap Failure:** With `SystemXRayModal` open (`aria-modal="true"`), `6/6` consecutive `Tab` presses escaped into background HUD controls (`Layers`, `15 Flood Zones`, `Dismiss onboarding hint`, `Collapse right inspector`, `Renting / Buying`, `City Planner`).

---

### Phase 3 — Adversarial API Fuzzing, Throttle, Brief Factuality & Headers

#### 3a. Fuzzing Results (`0` HTTP 500s, `0` Stack Traces)
All 12 adversarial payloads returned clean HTTP `400` JSON:
- `GET /v1/query`: `(0,0)` -> `400 OUT_OF_BOUNDS`; `(999,999)` -> `400 OUT_OF_BOUNDS`; `(abc,xyz)` -> `400 OUT_OF_BOUNDS`; empty params -> `400 OUT_OF_BOUNDS`; `city=<script>alert(1)</script>` -> `400 UNSUPPORTED_CITY` (raw XSS string echoed in JSON `"city"` field).
- `POST /v1/explain`: `(0,0)` -> `400 OUT_OF_BOUNDS`; `(999,999)` -> `400 OUT_OF_BOUNDS`; `("abc","xyz")` -> `400 OUT_OF_BOUNDS`; `lang="fr"` -> `400 INVALID_LANGUAGE`; `{}` -> `400 OUT_OF_BOUNDS`; `{not-json` -> `400 INVALID_REQUEST`; `city=<script>alert(1)</script>` -> `400 UNSUPPORTED_CITY`.

#### 3b. Concurrent Burst Throttle (12 × `POST /v1/explain`, Bellandur)
- **Status distribution:** **`8` × HTTP `200`** (`353–4,044 ms`), **`4` × HTTP `429`** (`{"message":"Too Many Requests"}`, `1,092–1,185 ms`). API Gateway edge rate limiting (`ThrottlingBurstLimit: 5, ThrottlingRateLimit: 2`) engaged cleanly without Lambda errors.

#### 3c. Factuality & Bilingual Parity vs. Master COG Pixels

| Location | COG Ground Truth (`dry`, `monsoon`, `delta`, `yearly_monsoon`) | EN Brief (`cache_hit`, `total_ms`) | HI Brief (`cache_hit`, `total_ms`) | Audit Assessment |
| :--- | :--- | :--- | :--- | :--- |
| **Bellandur** (`r688, c488`) | Dry `0%` (`0/23`), Monsoon `25%` (`7/28`), Delta `+25%`, `2023: 62.5%, 2024: 0%, 2025: 50%, 2026: 0%`, `60m: 27.0%`, `hotspot-09` `0.17 km` | `true, 126.83ms` — *"High Seasonal Water Expansion in Bengaluru Pixel"*; cites `25%`, CI `12.7%–43.4%`, `0%` in 2024/2026 to `62.5%` in 2023, `0.1747 km`. | `true, 53.20ms` — *"बेंगलुरु में 20 मीटर सेंटिनल-2 पिक्सल का विश्लेषण"*; cites `25%`, `27%` 60m, CI `12.7%–43.4%`. | EN accurate; HI fluent but generic headline, omits dry `0%` & `0.17 km` hotspot & hyacinth masking note. |
| **Ulsoor** (`r442, c223`) | Dry `78.3%` (`18/23`), Monsoon `100%` (`26/26`), Delta `+21.7%`, `2023–2026: 100%, 100%, 100%, 100%`, `60m: 99.6%` | `true, 335.25ms` — *"Permanent Water Pixel in Bengaluru"*; cites `100%`, `78.3%`, CIs, `99.6%`, consistent 2023–2026 presence. | `true, 95.31ms` — *"बेंगलुरु में 20 मीटर सेंटिनल-2 पिक्सल का विश्लेषण"*; **FALSELY claims `"वृद्धि का रुझान है"` (increasing trend) and `"आने वाले सालों में ... वृद्धि हो सकती है"`**. | **FAIL (`P1`):** HI hallucinates upward trend & future forecast on flat `100%` data; EN `total_ms > 300ms`. |
| **Indiranagar** (`r460, c335`) | Dry `0%` (`0/23`), Monsoon `5.3%` (`1/19`), `2023: 0%, 2024: 20%, 2025: 0%, 2026: 0%`, `60m: 4.5%`, nearest hotspot `2.34 km` | `true, 85.27ms` — *"Bengaluru Pixel 460x335 Water Frequency Analysis"*; **FALSELY says `"2023 to 2026 shows a slight increase"`**. | `true, 86.25ms` — *"बेंगलुरु में 20 मीटर सेंटिनल-2 पिक्सल का जलीय विश्लेषण"*; accurate numbers, **oddly recommends `"नियमित हवाई सर्वेक्षण"` (aerial surveys)**. | **FAIL (`P1`):** EN misstates 2024 spike as increasing trend & exposes `460x335`; HI recommendation unnatural. |
| **Varthur** (`r621, c885`) | Dry `18.2%` (`4/22`), Monsoon `33.3%` (`10/30`), `2023: 14.3%, 2024: 12.5%, 2025: 40%, 2026: 60%`, `60m: 35.6%`, `0.38 km` | `true, 96.99ms` — *"Moderate Seasonal Water Risk in Bengaluru Pixel"*; cites `33.3%`, `18.2%`, CIs, `35.6%`, increasing trend. | `true, 69.71ms` — *"बेंगलुरु में मॉनसून और शुष्क मौसम की स्थिति"*; cites `33.3%`, `18.2%`, `35.6%`, `0.3775 किमी`. | Numbers accurate; HI uses `"मॉनसून"` vs `"मानसून"` and 4-decimal `0.3775 किमी`. |

#### 3d. HTTP Response Headers
- **`LIVE_APP_URL` (`https://zameentime.amplify.app/`):**
  - Present: `strict-transport-security: max-age=47304000`, `x-content-type-options: nosniff`, `cache-control: public, max-age=3, s-maxage=31536000, stale-while-revalidate=31536000`.
  - **Missing:** `content-security-policy`, `x-frame-options`, `referrer-policy`, `permissions-policy`.
- **`LIVE_API_URL` (`/v1/health` & `OPTIONS /v1/explain`):**
  - `access-control-allow-origin: *`, `access-control-allow-methods: GET,OPTIONS,POST`, `access-control-allow-headers: authorization,content-type`, `OPTIONS` status `204`.
  - **Missing:** API security headers (`x-content-type-options: nosniff`) and scoped CORS origin restriction.

---

### Phase 4 — Static Security Sanitizers

- **`uv run ruff check --select S,B backend/`:** **FAILED (exit code `1`)** — `3` `S110` (`try`-`except`-`pass`) errors in `backend/lambdas/_query_core.py` lines `103`, `318`, `349`. (`uv run ruff check .` passes with default rule set.)
- **`cd frontend && npm audit --omit=dev`:** **PASS (`0` vulnerabilities)**.
- **`frontend/src/` secret/XSS pattern grep:** `0` `dangerouslySetInnerHTML`, `eval(`, `AKIA`, hardcoded AWS account IDs, or bearer secrets. One `innerHTML` match in `frontend/src/utils/mapMarkers.ts:4` (`createTargetPinElement`), which assigns a purely static SVG/CSS HTML string with zero interpolated variables (safe, though DOM element construction avoids `innerHTML` warnings).

---

### Phase 5 — Post-Audit AWS CloudWatch & X-Ray Forensics (`winterhacks` / `us-west-2`, last 20m)

- **CloudWatch Logs (`ServeApiFunction` & `ExplainFunction`):**
  - `zameentime-atlas-ServeApiFunction-F9gkH5qWuaMj`: `68` invocations, `3` cold starts (`1,521.9 ms`, `1,524.6 ms`, `1,482.9 ms`), **`0` `ERROR` / `Traceback` / timeout lines**, Duration `min=1.45 ms`, `p50=19.05 ms`, `p95=86.15 ms`, `max=904.28 ms`, max memory `235 MB / 1024 MB`.
  - `zameentime-atlas-ExplainFunction-abaWav36rWkk`: `26` invocations, `5` cold starts (`1,224.7–1,908.2 ms`), **`0` `ERROR` / `Traceback` / timeout lines**, Duration `min=1.59 ms`, `p50=71.66 ms`, `p95=781.46 ms`, `max=801.51 ms`, max memory `234 MB / 1024 MB`.
- **AWS X-Ray (`get-trace-summaries`):**
  - **`94` traces**, **`HasFault: 0`**, **`HasError: 0`**, **`HasThrottle: 0`**.
  - Trace durations: `min=7.0 ms`, `p50=31.0 ms`, `p95=2,304.0 ms`, `max=76,719.0 ms` (verified via `batch-get-traces` on `1-6b26d932-417062a00accce243f14a268`: actual Lambda execution segment was `904.3 ms` + `1,482.9 ms` Init; `76.7s` is a trace-summary aggregation anomaly, not a Lambda hang).
- **CloudWatch Alarms:**
  - `zameentime-atlas-PipelineFailedAlarm-yERaxcGctvD7`: **`OK`**
  - `zameentime-atlas-ServeApiErrorsAlarm-KpD64c3gWFWa`: **`OK`**
- **SQS Dead-Letter Queue (`PipelineFailureQueue`):**
  - `ApproximateNumberOfMessages: 0`, `ApproximateNumberOfMessagesNotVisible: 0`, `ApproximateNumberOfMessagesDelayed: 0`.
