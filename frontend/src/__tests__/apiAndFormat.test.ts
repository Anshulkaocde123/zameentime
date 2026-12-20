import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AtlasApiError,
  DEFAULT_API_BASE_URL,
  OutOfBoundsError,
  explainPixel,
  fetchAtlas,
  fetchRuns,
  getApiBaseUrl,
  queryPixel,
} from "../api/client";
import type {
  AtlasResponse,
  ConfidenceTier,
  ExplainResponse,
  QueryResponse,
  RiskClass,
  RunsResponse,
} from "../types/atlas";
import {
  buildCalibrationPresets,
  buildPlotPermalink,
  buildPrintableWinterReportHtml,
  buildWinterBriefText,
  cleanBriefText,
  formatBriefLatencyLabel,
  formatCalibrationName,
  formatPercent,
  formatSceneBadgeLabel,
  formatSignedDeltaPercent,
  formatWilsonRange,
  getConfidenceBadgeMeta,
  getRiskBadgeMeta,
  getWinterDecisionVerdict,
  parseInitialUrlState,
  resolveCalibrationCoords,
  resolvePlotLocationTitle,
  shouldShowOpticalHyacinthNote,
} from "../utils/format";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("API client & environment configuration", () => {
  it("resolves VITE_API_BASE_URL or falls back to the live AWS HTTP API v2 URL", () => {
    vi.stubEnv("VITE_API_BASE_URL", "");
    expect(getApiBaseUrl()).toBe(DEFAULT_API_BASE_URL);
    expect(DEFAULT_API_BASE_URL).toBe(
      "https://d7ookb0yx6.execute-api.us-west-2.amazonaws.com",
    );

    vi.stubEnv(
      "VITE_API_BASE_URL",
      "https://custom-atlas.example.com///",
    );
    expect(getApiBaseUrl()).toBe("https://custom-atlas.example.com");
  });

  it("parses GET /v1/atlas?city=bengaluru accurately", async () => {
    const sampleAtlas: AtlasResponse = {
      city: "bengaluru",
      active_run_id: "bengaluru-20261219-103424",
      updated_at: "2026-12-19T10:35:05.554082+00:00",
      serve_ms: 8.94,
      overlay_expires_in: 3600,
      overlay_corners: {
        top_left: [77.577, 13.062],
        top_right: [77.782, 13.062],
        bottom_right: [77.782, 12.877],
        bottom_left: [77.577, 12.877],
      },
      overlay_urls: {
        seasonal_expansion: "https://example.s3.amazonaws.com/seasonal.png",
        permanent_water: "https://example.s3.amazonaws.com/permanent.png",
        insufficient_data: "https://example.s3.amazonaws.com/insuff.png",
        rgb_dry_best: "https://example.s3.amazonaws.com/dry.png",
        rgb_monsoon_best: "https://example.s3.amazonaws.com/monsoon.png",
      },
      hotspots: [
        {
          id: "hotspot-01",
          area_hectares: 42.5,
          centroid_lat: 12.935,
          centroid_lon: 77.669,
          mean_dry_freq: 0.02,
          mean_monsoon_freq: 0.45,
          mean_seasonal_delta: 0.43,
          mean_valid_passes: 25.5,
          wilson_ci_low: 0.4,
          wilson_ci_high: 0.5,
        },
      ],
      calibration_points: {
        ulsoor_lake: [12.9818, 77.6203],
        bellandur_lake: { lat: 12.9369, lon: 77.6685 },
      },
      summary: {
        run_id: "bengaluru-20261219-103424",
        city: "bengaluru",
        generated_at: "2026-12-19T10:35:05+00:00",
        planned: 83,
        processed: 68,
        skipped_cloudy: 15,
        failed: 0,
        bands_saved_by_scl_pushdown: 45,
        archive_gb_scanned: 43.6972,
        total_worker_seconds: 201.989,
        mean_worker_ms: 2433.6,
      },
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(sampleAtlas), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const data = await fetchAtlas("bengaluru");
    expect(fetchMock).toHaveBeenCalledWith(
      `${getApiBaseUrl()}/v1/atlas?city=bengaluru`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(data.active_run_id).toBe("bengaluru-20261219-103424");
    expect(data.hotspots).toHaveLength(1);
    expect(data.overlay_urls.rgb_monsoon_best).toContain("monsoon.png");
  });

  it("parses GET /v1/query and throws typed OutOfBoundsError on HTTP 400", async () => {
    const sampleQuery: QueryResponse = {
      lat: 12.9369,
      lon: 77.6685,
      pixel_lat: 12.936917,
      pixel_lon: 77.66856,
      monsoon_water_count: 7,
      monsoon_valid_count: 28,
      monsoon_freq: 0.25,
      monsoon_wilson_ci: [0.1268, 0.4336],
      dry_water_count: 0,
      dry_valid_count: 23,
      dry_freq: 0.0,
      dry_wilson_ci: [0.0, 0.1431],
      seasonal_delta: 0.25,
      neighborhood_60m_mean_monsoon_freq: 0.2695,
      yearly_monsoon: {
        "2023": { water: 5, valid: 8, freq: 0.625 },
        "2024": { water: 0, valid: 7, freq: 0.0 },
        "2025": { water: 2, valid: 4, freq: 0.5 },
        "2026": { water: 0, valid: 9, freq: 0.0 },
      },
      confidence_tier: "HIGH",
      risk_class: "HIGH_SEASONAL_EXPANSION",
      nearest_hotspot: {
        id: "hotspot-09",
        area_hectares: 6.96,
        centroid_lat: 12.935395,
        centroid_lon: 77.668964,
        distance_km: 0.1747,
        mean_seasonal_delta: 0.2981,
        mean_monsoon_freq: 0.3206,
        mean_dry_freq: 0.0225,
      },
      telemetry: {
        total_ms: 12.78,
        cog_read_ms: 11.72,
        mvcc_cache_hit: true,
        active_run_id: "bengaluru-20261219-103424",
        pixel_row: 688,
        pixel_col: 488,
      },
    };

    const okMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(sampleQuery), { status: 200 }),
    );
    vi.stubGlobal("fetch", okMock);

    const parsed = await queryPixel(12.9369, 77.6685);
    expect(parsed.risk_class).toBe("HIGH_SEASONAL_EXPANSION");
    expect(parsed.telemetry.pixel_row).toBe(688);
    expect(parsed.yearly_monsoon["2023"].freq).toBe(0.625);

    const oobBody = {
      error: "OUT_OF_BOUNDS",
      message: "Coordinates (12.5, 77.6) lie outside Bengaluru coverage grid.",
      bounds: {
        min_lon: 77.58,
        min_lat: 12.88,
        max_lon: 77.78,
        max_lat: 13.06,
      },
    };
    const oobMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(oobBody), { status: 400 }),
    );
    vi.stubGlobal("fetch", oobMock);

    let caught: unknown;
    try {
      await queryPixel(12.5, 77.6);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OutOfBoundsError);
    expect((caught as OutOfBoundsError).status).toBe(400);
    expect((caught as OutOfBoundsError).code).toBe("OUT_OF_BOUNDS");
    expect((caught as OutOfBoundsError).bounds?.min_lon).toBe(77.58);

    const errMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "NO_ACTIVE_RUN", message: "Missing" }), {
        status: 404,
      }),
    );
    vi.stubGlobal("fetch", errMock);
    await expect(queryPixel(12.93, 77.66)).rejects.toBeInstanceOf(AtlasApiError);
  });

  it("parses GET /v1/runs?city=bengaluru accurately", async () => {
    const sampleRuns: RunsResponse = {
      active_run_id: "bengaluru-20261219-103424",
      run_id: "bengaluru-20261219-103424",
      serve_ms: 4.5,
      telemetry: {
        planned: 83,
        processed: 68,
        skipped_cloudy: 15,
        failed: 0,
        bands_saved_by_scl_pushdown: 45,
        archive_gb_scanned: 43.6972,
        total_worker_seconds: 201.989,
        mean_worker_ms: 2433.6,
        concurrency: 50,
      },
      meta: {
        completed_at: "2026-12-19T10:35:05.554082+00:00",
        master_cog_key: "runs/bengaluru-20261219-103424/master_atlas.tif",
        clearest_dry_scene: {
          scene_id: "S2C_T43PGQ_20250412T051838_L2A",
          year: 2025,
          season: "dry",
          clear_fraction: 1,
          visual_href: "https://example.com/dry.tif",
        },
        clearest_monsoon_scene: {
          scene_id: "S2B_T43PGQ_20261029T052235_L2A",
          year: 2026,
          season: "monsoon",
          clear_fraction: 1,
          visual_href: "https://example.com/monsoon.tif",
        },
        calibration_validation: {
          bellandur_lake: {
            lat: 12.9369,
            lon: 77.6685,
            monsoon_freq: 0.25,
            dry_freq: 0,
            monsoon_wilson_ci: [0.1268, 0.4336],
          },
        },
      },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(sampleRuns), { status: 200 }),
      ),
    );

    const runs = await fetchRuns("bengaluru");
    expect(runs.telemetry.planned).toBe(83);
    expect(runs.telemetry.concurrency).toBe(50);
    expect(runs.meta.master_cog_key).toContain("master_atlas.tif");
  });

  it("posts JSON to POST /v1/explain with AbortSignal and parses bilingual ExplainResponse", async () => {
    const sampleExplain: ExplainResponse = {
      city: "bengaluru",
      active_run_id: "bengaluru-20261219-103424",
      lang: "hi",
      lat: 12.9369,
      lon: 77.6685,
      pixel_row: 688,
      pixel_col: 488,
      risk_class: "HIGH_SEASONAL_EXPANSION",
      confidence_tier: "HIGH",
      brief: {
        headline: "हॉटस्पॉट-09 के पास उच्च मौसमी जल विस्तार",
        summary: "मानसून में जल आवृत्ति 25.0% रही जबकि शुष्क मौसम में 0.0% रही।",
        key_drivers: ["मानसून 25.0% बनाम शुष्क 0.0%", "निकटतम hotspot-09 0.17 किमी"],
        recommendation: "मानसून पूर्व जल निकासी का निरीक्षण करें।",
        spoken_script: "इस पिक्सल में मानसून के दौरान 25 प्रतिशत जलभराव देखा गया।",
      },
      audio_url: "https://test.s3.us-west-2.amazonaws.com/runs/1/briefs/688_488_hi.mp3",
      audio_expires_in: 3600,
      voice: {
        id: "Kajal",
        engine: "neural",
        language_code: "hi-IN",
      },
      telemetry: {
        total_ms: 420.5,
        bedrock_ms: 280.1,
        polly_ms: 120.4,
        cache_hit: false,
        model_id: "us.amazon.nova-lite-v1:0",
      },
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(sampleExplain), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const controller = new AbortController();
    const res = await explainPixel({
      lat: 12.9369,
      lon: 77.6685,
      lang: "hi",
      include_audio: true,
      signal: controller.signal,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `${getApiBaseUrl()}/v1/explain`,
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          lat: 12.9369,
          lon: 77.6685,
          city: "bengaluru",
          lang: "hi",
          include_audio: true,
        }),
      }),
    );
    expect(res.lang).toBe("hi");
    expect(res.voice.id).toBe("Kajal");
    expect(res.voice.language_code).toBe("hi-IN");
    expect(res.telemetry.cache_hit).toBe(false);
    expect(res.brief.headline).toContain("हॉटस्पॉट-09");

    // Verify error handling on OUT_OF_BOUNDS and 502 INVALID_BRIEF_OUTPUT
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: "OUT_OF_BOUNDS",
            message: "Outside grid",
            bounds: { min_lon: 77.58, min_lat: 12.88, max_lon: 77.78, max_lat: 13.06 },
          }),
          { status: 400 },
        ),
      ),
    );
    await expect(
      explainPixel({ lat: 12.5, lon: 77.6, lang: "en", include_audio: false }),
    ).rejects.toBeInstanceOf(OutOfBoundsError);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: "INVALID_BRIEF_OUTPUT", message: "Bad JSON" }),
          { status: 502 },
        ),
      ),
    );
    await expect(
      explainPixel({ lat: 12.9369, lon: 77.6685, lang: "en", include_audio: true }),
    ).rejects.toBeInstanceOf(AtlasApiError);
  });
});

describe("Hydrology formatting, Wilson CI, & badge mapping", () => {
  it("maps all 5 risk classes and 4 confidence tiers deterministically", () => {
    const risks: RiskClass[] = [
      "PERMANENT_WATER",
      "HIGH_SEASONAL_EXPANSION",
      "MODERATE_SEASONAL_WATER",
      "LOW_SIGNAL_DRY",
      "INSUFFICIENT_DATA",
    ];
    for (const r of risks) {
      const meta = getRiskBadgeMeta(r);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.badgeClass.length).toBeGreaterThan(0);
    }
    expect(getRiskBadgeMeta("HIGH_SEASONAL_EXPANSION").label).toBe("High Monsoon Surge");
    expect(getRiskBadgeMeta("MODERATE_SEASONAL_WATER").label).toBe("Moderate Seasonal Water");
    expect(getRiskBadgeMeta("PERMANENT_WATER").label).toBe("Permanent Water Body");
    expect(getRiskBadgeMeta("LOW_SIGNAL_DRY").label).toBe("Usually Dry");
    expect(getRiskBadgeMeta("INSUFFICIENT_DATA").label).toBe("Cloud-Obscured / Low Data");
    expect(getRiskBadgeMeta("HIGH_SEASONAL_EXPANSION").badgeClass).toContain("rose");
    expect(getRiskBadgeMeta("PERMANENT_WATER").badgeClass).toContain("blue");

    const tiers: ConfidenceTier[] = [
      "HIGH",
      "MODERATE",
      "LOW",
      "INSUFFICIENT_DATA",
    ];
    for (const t of tiers) {
      const meta = getConfidenceBadgeMeta(t);
      expect(meta.label.length).toBeGreaterThan(0);
    }
    expect(getConfidenceBadgeMeta("HIGH").badgeClass).toContain("emerald");
  });

  it("formats percentages, signed deltas, and 95% Wilson CI bounds cleanly", () => {
    expect(formatPercent(0.25)).toBe("25.0%");
    expect(formatPercent(Number.NaN)).toBe("0.0%");
    expect(formatSignedDeltaPercent(0.25)).toBe("+25.0%");
    expect(formatSignedDeltaPercent(-0.125)).toBe("-12.5%");
    expect(formatSignedDeltaPercent(0)).toBe("0.0%");
    expect(formatWilsonRange([0.1268, 0.4336])).toBe("12.7–43.4%");
    expect(formatWilsonRange([0, 0.1431])).toBe("0.0–14.3%");
  });

  it("resolves both tuple and object calibration coordinates and scene date badges", () => {
    expect(resolveCalibrationCoords([12.98, 77.62], 0, 0)).toEqual({
      lat: 12.98,
      lon: 77.62,
    });
    expect(resolveCalibrationCoords({ lat: 12.9369, lon: 77.6685 }, 0, 0)).toEqual({
      lat: 12.9369,
      lon: 77.6685,
    });
    expect(resolveCalibrationCoords(undefined, 12.95, 77.74)).toEqual({
      lat: 12.95,
      lon: 77.74,
    });

    const presets = buildCalibrationPresets({
      ulsoor_lake: [12.982, 77.621],
    });
    expect(presets).toHaveLength(5);
    expect(presets[0].lat).toBe(12.982);
    expect(presets[1].key).toBe("bellandur_lake");

    expect(
      formatSceneBadgeLabel(
        {
          scene_id: "S2C_T43PGQ_20250412T051838_L2A",
          year: 2025,
          season: "dry",
          clear_fraction: 1,
          visual_href: "https://example.com/dry.tif",
        },
        "Dry",
      ),
    ).toBe("Dry · Apr 2025");

    expect(
      formatSceneBadgeLabel(
        {
          scene_id: "S2B_T43PGQ_20261029T052235_L2A",
          year: 2026,
          season: "monsoon",
          clear_fraction: 1,
          visual_href: "https://example.com/monsoon.tif",
        },
        "Monsoon",
      ),
    ).toBe("Monsoon · Oct 2026");

    expect(formatCalibrationName("indiranagar_control")).toBe("Indiranagar");
    expect(formatCalibrationName("custom_point")).toBe("Custom Point");
  });

  it("computes deterministic plain-English winter decision verdicts for all 5 risk tiers & both personas", () => {
    const highHome = getWinterDecisionVerdict(
      {
        risk_class: "HIGH_SEASONAL_EXPANSION",
        monsoon_freq: 0.25,
        dry_freq: 0.0,
        seasonal_delta: 0.25,
        monsoon_water_count: 7,
        monsoon_valid_count: 28,
      },
      "homebuyer",
    );
    expect(highHome.tone).toBe("red");
    expect(highHome.badgeLabel).toBe("Hidden Monsoon Flood Risk");
    expect(highHome.cardClass).toContain("bg-[#1A1F27]");
    expect(highHome.cardClass).toContain("border-l-red-500");
    expect(highHome.headlineCopy).toContain("looks dry in December (0%)");
    expect(highHome.headlineCopy).toContain("7 of 28 monsoon passes (+25% surge)");

    const highCivic = getWinterDecisionVerdict(
      {
        risk_class: "HIGH_SEASONAL_EXPANSION",
        monsoon_freq: 0.25,
        dry_freq: 0.0,
        seasonal_delta: 0.25,
        monsoon_water_count: 7,
        monsoon_valid_count: 28,
      },
      "civic",
    );
    expect(highCivic.badgeLabel).toBe("Hidden Monsoon Flood Risk");
    expect(highCivic.headlineCopy).toContain("Prioritize storm-drain desilting");
    expect(highCivic.headlineCopy).toContain("+25%");

    const permHome = getWinterDecisionVerdict(
      {
        risk_class: "PERMANENT_WATER",
        monsoon_freq: 0.9,
        dry_freq: 0.8,
        seasonal_delta: 0.1,
        monsoon_water_count: 18,
        monsoon_valid_count: 20,
      },
      "homebuyer",
    );
    expect(permHome.tone).toBe("blue-amber");
    expect(permHome.badgeLabel).toBe("Permanent Lake / Buffer Zone");
    expect(permHome.cardClass).toContain("border-l-blue-500");
    expect(permHome.headlineCopy).toContain("dry winter (80%) and monsoon (90%)");
    expect(permHome.headlineCopy).toContain("NGT and BBMP");

    const permCivic = getWinterDecisionVerdict(
      {
        risk_class: "PERMANENT_WATER",
        monsoon_freq: 0.9,
        dry_freq: 0.8,
        seasonal_delta: 0.1,
        monsoon_water_count: 18,
        monsoon_valid_count: 20,
      },
      "civic",
    );
    expect(permCivic.headlineCopy).toContain("20 monsoon observations");
    expect(permCivic.headlineCopy).toContain("water-hyacinth");

    const modHome = getWinterDecisionVerdict(
      {
        risk_class: "MODERATE_SEASONAL_WATER",
        monsoon_freq: 0.18,
        dry_freq: 0.02,
        seasonal_delta: 0.16,
        monsoon_water_count: 5,
        monsoon_valid_count: 28,
      },
      "homebuyer",
    );
    expect(modHome.tone).toBe("amber");
    expect(modHome.badgeLabel).toBe("Moderate Monsoon Pooling");
    expect(modHome.cardClass).toContain("border-l-amber-500");
    expect(modHome.headlineCopy).toContain("mostly dry in December (2%)");
    expect(modHome.headlineCopy).toContain("18% across 5 of 28 passes");

    const modCivic = getWinterDecisionVerdict(
      {
        risk_class: "MODERATE_SEASONAL_WATER",
        monsoon_freq: 0.18,
        dry_freq: 0.02,
        seasonal_delta: 0.16,
        monsoon_water_count: 5,
        monsoon_valid_count: 28,
      },
      "civic",
    );
    expect(modCivic.headlineCopy).toContain("+16% increase");

    const dryHome = getWinterDecisionVerdict(
      {
        risk_class: "LOW_SIGNAL_DRY",
        monsoon_freq: 0.0,
        dry_freq: 0.0,
        seasonal_delta: 0.0,
        monsoon_water_count: 0,
        monsoon_valid_count: 25,
      },
      "homebuyer",
    );
    expect(dryHome.tone).toBe("green");
    expect(dryHome.badgeLabel).toBe("Consistently Dry Ground");
    expect(dryHome.cardClass).toContain("border-l-emerald-500");
    expect(dryHome.headlineCopy).toContain("December (0%) and the monsoon (0%)");

    const dryCivic = getWinterDecisionVerdict(
      {
        risk_class: "LOW_SIGNAL_DRY",
        monsoon_freq: 0.0,
        dry_freq: 0.0,
        seasonal_delta: 0.0,
        monsoon_water_count: 0,
        monsoon_valid_count: 25,
      },
      "civic",
    );
    expect(dryCivic.headlineCopy).toContain("reliably dry across seasons");

    const insuff = getWinterDecisionVerdict(
      {
        risk_class: "INSUFFICIENT_DATA",
        monsoon_freq: 0.0,
        dry_freq: 0.0,
        seasonal_delta: 0.0,
        monsoon_water_count: 0,
        monsoon_valid_count: 1,
      },
      "homebuyer",
    );
    expect(insuff.tone).toBe("slate");
    expect(insuff.badgeLabel).toBe("Cloud-Obscured Satellite View");
    expect(insuff.cardClass).toContain("border-l-slate-500");
    expect(insuff.headlineCopy).toContain("1 monsoon passes");
  });

  it("evaluates optical hyacinth masking rule, location titles, and brief latency pills", () => {
    // Bellandur pattern: >= 10 valid passes, has 0% year (>=2 valid) and >=30% year
    expect(
      shouldShowOpticalHyacinthNote({
        monsoon_valid_count: 28,
        yearly_monsoon: {
          "2023": { water: 5, valid: 8, freq: 0.625 },
          "2024": { water: 0, valid: 7, freq: 0.0 },
          "2025": { water: 2, valid: 4, freq: 0.5 },
          "2026": { water: 0, valid: 9, freq: 0.0 },
        },
      }),
    ).toBe(true);

    // Too few total monsoon passes (< 10)
    expect(
      shouldShowOpticalHyacinthNote({
        monsoon_valid_count: 9,
        yearly_monsoon: {
          "2023": { water: 3, valid: 4, freq: 0.75 },
          "2024": { water: 0, valid: 5, freq: 0.0 },
        },
      }),
    ).toBe(false);

    // Zero-water year has < 2 valid passes
    expect(
      shouldShowOpticalHyacinthNote({
        monsoon_valid_count: 12,
        yearly_monsoon: {
          "2023": { water: 5, valid: 11, freq: 0.45 },
          "2024": { water: 0, valid: 1, freq: 0.0 },
        },
      }),
    ).toBe(false);

    // Permanent water with no 0% year
    expect(
      shouldShowOpticalHyacinthNote({
        monsoon_valid_count: 24,
        yearly_monsoon: {
          "2023": { water: 6, valid: 6, freq: 1.0 },
          "2024": { water: 5, valid: 6, freq: 0.833 },
          "2025": { water: 6, valid: 6, freq: 1.0 },
          "2026": { water: 6, valid: 6, freq: 1.0 },
        },
      }),
    ).toBe(false);

    // Consistently dry site (no >=30% year)
    expect(
      shouldShowOpticalHyacinthNote({
        monsoon_valid_count: 25,
        yearly_monsoon: {
          "2023": { water: 0, valid: 6, freq: 0.0 },
          "2024": { water: 0, valid: 6, freq: 0.0 },
          "2025": { water: 1, valid: 6, freq: 0.167 },
          "2026": { water: 0, valid: 7, freq: 0.0 },
        },
      }),
    ).toBe(false);

    // Human location title resolution within 1.2 km
    expect(resolvePlotLocationTitle(12.9369, 77.6685)).toBe("Bellandur Lake");
    expect(resolvePlotLocationTitle(12.96, 77.6)).toBe("Selected Bengaluru Plot");

    // Restrained latency formatting
    expect(formatBriefLatencyLabel(60, true)).toBe("Cached · 60ms");
    expect(formatBriefLatencyLabel(2500, false)).toBe("Live · 2.5s");
    expect(formatBriefLatencyLabel(350, false)).toBe("Live · 350ms");
  });

  it("builds plot permalinks, parses initial URL state, and formats Winter Inspection Memos", () => {
    const link = buildPlotPermalink(
      12.9369,
      77.6685,
      "swipe",
      "https://atlas.zameentime.in",
      "/",
    );
    expect(link).toBe(
      "https://atlas.zameentime.in/?lat=12.936900&lon=77.668500&mode=swipe",
    );

    expect(parseInitialUrlState("?lat=12.9784&lon=77.6408&mode=swipe")).toEqual({
      lat: 12.9784,
      lon: 77.6408,
      mode: "swipe",
    });
    expect(parseInitialUrlState("?lat=bad&lon=77.6&mode=heatmap")).toEqual({
      lat: null,
      lon: null,
      mode: "heatmap",
    });
    expect(parseInitialUrlState("?lat=999&lon=77.6")).toEqual({
      lat: null,
      lon: null,
      mode: "heatmap",
    });

    const sampleQuery: QueryResponse = {
      city: "bengaluru",
      lat: 12.9369,
      lon: 77.6685,
      pixel_lat: 12.936917,
      pixel_lon: 77.66856,
      monsoon_water_count: 7,
      monsoon_valid_count: 28,
      monsoon_freq: 0.25,
      monsoon_wilson_ci: [0.1268, 0.4336],
      dry_water_count: 0,
      dry_valid_count: 23,
      dry_freq: 0.0,
      dry_wilson_ci: [0.0, 0.1431],
      seasonal_delta: 0.25,
      neighborhood_60m_mean_monsoon_freq: 0.2695,
      yearly_monsoon: {
        "2023": { water: 5, valid: 8, freq: 0.625 },
        "2024": { water: 0, valid: 7, freq: 0.0 },
        "2025": { water: 2, valid: 4, freq: 0.5 },
        "2026": { water: 0, valid: 9, freq: 0.0 },
      },
      confidence_tier: "HIGH",
      risk_class: "HIGH_SEASONAL_EXPANSION",
      nearest_hotspot: {
        id: "hotspot-09",
        area_hectares: 6.96,
        centroid_lat: 12.9354,
        centroid_lon: 77.669,
        distance_km: 0.17,
        mean_seasonal_delta: 0.2981,
        mean_monsoon_freq: 0.32,
        mean_dry_freq: 0.02,
      },
      telemetry: {
        total_ms: 14.5,
        cog_read_ms: 12.1,
        mvcc_cache_hit: true,
        active_run_id: "bengaluru-20261219-123230",
        pixel_row: 688,
        pixel_col: 488,
      },
    };
    const verdict = getWinterDecisionVerdict(sampleQuery, "homebuyer");
    const memoNoAi = buildWinterBriefText({
      queryResult: sampleQuery,
      persona: "homebuyer",
      verdict,
      permalink: link,
      generatedAtIso: "2026-12-19T12:45:00Z",
    });
    expect(memoNoAi).toContain("ZAMEENTIME: WATER ATLAS — WINTER INSPECTION MEMO");
    expect(memoNoAi).toContain("Audience Persona   : Renting / Buying");
    expect(memoNoAi).toContain("Hidden Monsoon Flood Risk");
    expect(memoNoAi).toContain("Row 688, Col 488");
    expect(memoNoAi).toContain("12.7–43.4%");
    expect(memoNoAi).toContain("2023: 62.5% (5/8 passes)");
    expect(memoNoAi).toContain("hotspot-09");
    expect(memoNoAi).toContain("bengaluru-20261219-123230");
    expect(memoNoAi).toContain(link);

    const printableHtml = buildPrintableWinterReportHtml({
      queryResult: sampleQuery,
      persona: "homebuyer",
      verdict,
      locationTitle: "Bellandur Lake",
      permalink: link,
      generatedAtIso: "2026-12-19T12:45:00Z",
      brief: {
        city: "bengaluru",
        active_run_id: "bengaluru-20261219-123230",
        lang: "en",
        lat: 12.9369,
        lon: 77.6685,
        pixel_row: 688,
        pixel_col: 488,
        risk_class: "HIGH_SEASONAL_EXPANSION",
        confidence_tier: "HIGH",
        brief: {
          headline: "Seasonal Surge <script>alert(1)</script>",
          summary: "Dry baseline 0.0% vs monsoon 25.0%.",
          key_drivers: ["Monsoon 25.0% vs Dry 0.0%"],
          recommendation: "Inspect sump pumps before lease.",
          spoken_script: "Seasonal surge detected.",
        },
        audio_url: null,
        audio_expires_in: 3600,
        voice: { id: "Kajal", engine: "neural", language_code: "en-IN" },
        telemetry: {
          total_ms: 80,
          bedrock_ms: 0,
          polly_ms: 0,
          cache_hit: true,
          model_id: "us.amazon.nova-lite-v1:0",
        },
      },
    });
    expect(printableHtml).toContain("ZameenTime: Water Atlas — Winter Inspection Report");
    expect(printableHtml).toContain("Bellandur Lake");
    expect(printableHtml).toContain("Hidden Monsoon Flood Risk");
    expect(printableHtml).toContain("bengaluru-20261219-123230");
    expect(printableHtml).toContain("Optical Note:");
    expect(printableHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(printableHtml).not.toContain("<script>alert(1)</script>");
  });

  it("cleanBriefText strips leaked uppercase enum tokens cleanly without changing numeric stats", () => {
    expect(
      cleanBriefText("Ulsoor Lake: Permanent water, FLAT_PERMANENT trend"),
    ).toBe("Ulsoor Lake: Permanent Water Basin (2023–2026)");

    expect(
      cleanBriefText(
        "Summary: 78.3% dry baseline and 100% monsoon with FLAT_PERMANENT and OPTICAL_MASKED_VARIABLE.",
      ),
    ).toBe(
      "Summary: 78.3% dry baseline and 100% monsoon with stable permanent water (2023–2026) and intermittent open-water visibility.",
    );

    expect(
      cleanBriefText(
        "Bellandur Lake shows 25% monsoon (CI: 12.7-43.4%) near hotspot-09 (0.17 km).",
      ),
    ).toBe(
      "Bellandur Lake shows 25% monsoon (CI: 12.7-43.4%) near hotspot-09 (0.17 km).",
    );
  });
});
