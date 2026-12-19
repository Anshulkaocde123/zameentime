import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapDock } from "../components/MapDock";
import { PinInspector } from "../components/PinInspector";
import { SystemXRayModal } from "../components/SystemXRayModal";
import type { ExplainResponse, QueryResponse, RunsResponse } from "../types/atlas";

function makeQueryResult(row: number, col: number): QueryResponse {
  return {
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
    nearest_hotspot: null,
    telemetry: {
      total_ms: 12.0,
      cog_read_ms: 10.5,
      mvcc_cache_hit: true,
      active_run_id: "bengaluru-20261219-103424",
      pixel_row: row,
      pixel_col: col,
    },
  };
}

function makeExplainResponse(lang: "en" | "hi"): ExplainResponse {
  return {
    city: "bengaluru",
    active_run_id: "bengaluru-20261219-103424",
    lang,
    lat: 12.9369,
    lon: 77.6685,
    pixel_row: 688,
    pixel_col: 488,
    risk_class: "HIGH_SEASONAL_EXPANSION",
    confidence_tier: "HIGH",
    brief: {
      headline:
        lang === "en"
          ? "Seasonal Water Surge Near Pixel 688,488"
          : "पिक्सल 688,488 के पास मौसमी जल विस्तार",
      summary:
        lang === "en"
          ? "Monsoon frequency reached 25.0% across 7/28 passes."
          : "मानसून में 28 में से 7 पास में 25.0% जल विस्तार दर्ज हुआ।",
      key_drivers: ["Monsoon 25.0% vs Dry 0.0%", "60m mean 27.0%"],
      recommendation: "Verify stormwater outflow channels before monsoon peak.",
      spoken_script: "Monsoon water detection reached twenty five percent across twenty eight passes.",
    },
    audio_url: `https://example.s3.us-west-2.amazonaws.com/brief_${lang}.mp3`,
    audio_expires_in: 3600,
    voice: {
      id: "Kajal",
      engine: "neural",
      language_code: lang === "hi" ? "hi-IN" : "en-IN",
    },
    telemetry: {
      total_ms: 350.0,
      bedrock_ms: 210.4,
      polly_ms: 118.2,
      cache_hit: false,
      model_id: "us.amazon.nova-lite-v1:0",
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PinInspector AI Hydrologist Brief panel", () => {
  it("generates English brief + audio, clears on language toggle & pixel switch, and handles errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeExplainResponse("en")), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: "INVALID_BRIEF_OUTPUT", message: "Upstream model error" }),
          { status: 502 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(688, 488)}
        isLoading={false}
        onFlyToNearestHotspot={() => {}}
      />,
    );

    expect(screen.getByText("Location Water Report")).toBeInTheDocument();
    expect(screen.getByText("High Monsoon Surge")).toBeInTheDocument();
    expect(
      screen.getByText("12.9369°N, 77.6686°E · Cell r688, c488"),
    ).toBeInTheDocument();
    expect(screen.getByText("Monsoon Water Presence")).toBeInTheDocument();
    expect(screen.getByText("Dry-Season Baseline")).toBeInTheDocument();
    expect(screen.getByText("Monsoon Surge")).toBeInTheDocument();
    expect(screen.getByText("Surrounding 60m")).toBeInTheDocument();
    const likelyRange = screen.getByText("Likely range: 12.7–43.4%");
    expect(likelyRange).toHaveAttribute(
      "title",
      "95% Wilson confidence interval across clear Sentinel-2 passes",
    );

    expect(screen.getByText("AI Hydrologist Brief")).toBeInTheDocument();
    const generateBtn = screen.getByRole("button", { name: /Generate Brief & Audio/i });
    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(
        screen.getByText("Seasonal Water Surge Near Pixel 688,488"),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("Monsoon 25.0% vs Dry 0.0%")).toBeInTheDocument();
    expect(
      screen.getByText("Verify stormwater outflow channels before monsoon peak."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Voice Brief · Amazon Polly (Kajal Neural)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/us\.amazon\.nova-lite-v1:0 · Bedrock 210ms · Polly 118ms · Cache MISS/),
    ).toBeInTheDocument();

    const audioEl = document.querySelector("audio");
    expect(audioEl).not.toBeNull();
    expect(audioEl?.getAttribute("src")).toBe(
      "https://example.s3.us-west-2.amazonaws.com/brief_en.mp3",
    );

    // Switching language to हिन्दी auto-clears the English brief
    fireEvent.click(screen.getByRole("button", { name: "हिन्दी" }));
    expect(
      screen.queryByText("Seasonal Water Surge Near Pixel 688,488"),
    ).not.toBeInTheDocument();

    // Error state displays non-blocking alert banner
    fireEvent.click(screen.getByRole("button", { name: /Generate Brief & Audio/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Upstream model error");
    });

    // Selecting a new pixel auto-clears error & brief state
    rerender(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(689, 490)}
        isLoading={false}
        onFlyToNearestHotspot={() => {}}
      />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders MapDock plain-English labels with 85% default opacity and SystemXRayModal", async () => {
    render(
      <MapDock
        viewMode="heatmap"
        layerVisibility={{
          seasonal_expansion: true,
          permanent_water: true,
          insufficient_data: false,
        }}
        onToggleLayer={() => {}}
        masterOpacity={85}
        onOpacityChange={() => {}}
        hotspots={[]}
        selectedHotspotId={null}
        onSelectHotspot={() => {}}
      />,
    );

    expect(screen.getByText("Moderate")).toBeInTheDocument();
    expect(screen.getByText("High Surge")).toBeInTheDocument();
    expect(screen.getByText("Permanent Water")).toBeInTheDocument();
    expect(screen.queryByText("Overlay Opacity")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Layers$/i }));
    expect(screen.getByText("Monsoon Water Surge (+12%+)")).toBeInTheDocument();
    expect(screen.getByText("Cloud-Obscured Areas")).toBeInTheDocument();
    expect(screen.getByText("Overlay Opacity")).toBeInTheDocument();
    expect(screen.getByText("85%")).toBeInTheDocument();

    const runsPayload: RunsResponse = {
      city: "bengaluru",
      active_run_id: "bengaluru-20261219-103424",
      run_id: "bengaluru-20261219-103424",
      serve_ms: 14.2,
      telemetry: {
        planned: 83,
        processed: 56,
        skipped_cloudy: 27,
        failed: 0,
        bands_saved_by_scl_pushdown: 45,
        total_worker_seconds: 136.1,
        mean_worker_ms: 2430,
        archive_gb_scanned: 43.7,
        concurrency: 50,
      },
      meta: {
        completed_at: "2026-12-19T10:35:05Z",
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(runsPayload), { status: 200 })),
    );

    render(<SystemXRayModal isOpen={true} onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByText("83")).toBeInTheDocument();
    });
    expect(screen.getByText("45")).toBeInTheDocument();
    expect(screen.getByText("50x")).toBeInTheDocument();
    expect(screen.getByText("2.43s")).toBeInTheDocument();
    expect(screen.getByText("~$0.08 / City Refresh")).toBeInTheDocument();
    expect(screen.getByText("~$0.002 / 1K Pin Reads")).toBeInTheDocument();
    expect(screen.getByText("54% I/O Eliminated")).toBeInTheDocument();
    expect(screen.getByText("$0 Repeat AI/Voice")).toBeInTheDocument();
  });

  it("renders Winter Decision Card, switches personas, copies plot link, and exports Winter Brief (.txt)", async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const createdBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const createObjectUrlMock = vi.fn((blob: Blob) => {
      createdBlobs.push(blob);
      return "blob:zameentime-test";
    });
    const revokeObjectUrlMock = vi.fn();
    URL.createObjectURL = createObjectUrlMock;
    URL.revokeObjectURL = revokeObjectUrlMock;

    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(
          new Response(JSON.stringify(makeExplainResponse("en")), { status: 200 }),
        ),
      );

      render(
        <PinInspector
          isOpen={true}
          onToggleOpen={() => {}}
          queryResult={makeQueryResult(688, 488)}
          isLoading={false}
          viewMode="swipe"
          onFlyToNearestHotspot={() => {}}
        />,
      );

      // Default persona: Homebuyer / Tenant
      expect(
        screen.getByText("WINTER BLINDSPOT — HIGH FLOOD SURGE"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Inspect basement drainage, plinth height, and sump pumps/),
      ).toBeInTheDocument();

      // Switch to Civic Planner
      fireEvent.click(screen.getByRole("button", { name: "Civic Planner" }));
      expect(
        screen.getByText(/Priority winter desilting window: high seasonal surge/),
      ).toBeInTheDocument();

      // Copy Plot Link -> copies permalink and shows "Copied!"
      fireEvent.click(screen.getByRole("button", { name: /Copy Plot Link/i }));
      await waitFor(() => {
        expect(screen.getByText("Copied!")).toBeInTheDocument();
      });
      expect(writeTextMock).toHaveBeenCalledWith(
        `${window.location.origin}${window.location.pathname}?lat=12.936900&lon=77.668500&mode=swipe`,
      );

      // Generate AI Hydrologist brief then export Winter Brief (.txt)
      fireEvent.click(screen.getByRole("button", { name: /Generate Brief & Audio/i }));
      await waitFor(() => {
        expect(
          screen.getByText("Seasonal Water Surge Near Pixel 688,488"),
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: /Export Winter Brief \(\.txt\)/i }),
      );
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:zameentime-test");

      const exportedText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(createdBlobs[0]);
      });
      expect(exportedText).toContain("Audience Persona   : Civic Planner");
      expect(exportedText).toContain("WINTER BLINDSPOT — HIGH FLOOD SURGE");
      expect(exportedText).toContain("Seasonal Water Surge Near Pixel 688,488");
      expect(exportedText).toContain("bengaluru-20261219-103424");
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
