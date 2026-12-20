import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapDock } from "../components/MapDock";
import { PinInspector } from "../components/PinInspector";
import { SystemXRayModal } from "../components/SystemXRayModal";
import {
  createHotspotBadgeElement,
  createTargetPinElement,
} from "../utils/mapMarkers";
import type {
  ExplainResponse,
  QueryResponse,
  RiskClass,
  RunsResponse,
} from "../types/atlas";

function makeQueryResult(
  row: number,
  col: number,
  overrides: Partial<QueryResponse> = {},
): QueryResponse {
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
    nearest_hotspot: {
      id: "hotspot-09",
      area_hectares: 6.96,
      centroid_lat: 12.935395,
      centroid_lon: 77.668964,
      distance_km: 0.17,
      mean_seasonal_delta: 0.2981,
      mean_monsoon_freq: 0.32,
      mean_dry_freq: 0.02,
    },
    telemetry: {
      total_ms: 12.0,
      cog_read_ms: 10.5,
      mvcc_cache_hit: true,
      active_run_id: "bengaluru-20261219-103424",
      pixel_row: row,
      pixel_col: col,
    },
    ...overrides,
  };
}

function makeExplainResponse(
  lang: "en" | "hi",
  overrides: Partial<ExplainResponse["telemetry"]> = {},
): ExplainResponse {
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
      spoken_script:
        "Monsoon water detection reached twenty five percent across twenty eight passes.",
    },
    audio_url: `https://example.s3.us-west-2.amazonaws.com/brief_${lang}.mp3`,
    audio_expires_in: 3600,
    voice: {
      id: "Kajal",
      engine: "neural",
      language_code: lang === "hi" ? "hi-IN" : "en-IN",
    },
    telemetry: {
      total_ms: 2500.0,
      bedrock_ms: 1900.4,
      polly_ms: 520.2,
      cache_hit: false,
      model_id: "us.amazon.nova-lite-v1:0",
      ...overrides,
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PinInspector progressive disclosure & AI Voice Brief", () => {
  it("renders 3-second Level 1 view, switches personas, generates AI Voice Brief, and handles errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(makeExplainResponse("en", { cache_hit: true, total_ms: 60 })),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "INVALID_BRIEF_OUTPUT",
            message: "Upstream model error",
          }),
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

    // Level 1 compact header (human locality title + mono coords, no raw grid index)
    expect(screen.getByText("Bellandur Lake")).toBeInTheDocument();
    expect(screen.getByText("12.9369°N, 77.6686°E")).toBeInTheDocument();
    expect(screen.queryByText(/Cell r688, c488/)).not.toBeInTheDocument();

    // Level 1 audience segmented control & Winter Verdict Card
    const rentBuyBtn = screen.getByRole("button", { name: "Renting / Buying" });
    const plannerBtn = screen.getByRole("button", { name: "City Planner" });
    expect(rentBuyBtn).toHaveAttribute("aria-pressed", "true");
    expect(plannerBtn).toHaveAttribute("aria-pressed", "false");

    expect(screen.getByText("Hidden Monsoon Flood Risk")).toBeInTheDocument();
    expect(
      screen.getByText(/Inspect basement drainage, plinth height, and backup sump pumps/),
    ).toBeInTheDocument();

    fireEvent.click(plannerBtn);
    expect(plannerBtn).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByText(/Prioritize storm-drain desilting, culvert clearance/),
    ).toBeInTheDocument();

    // Simple Dry vs Monsoon comparison row without statistical clutter
    expect(screen.getByText("Dry Winter (Now)")).toBeInTheDocument();
    expect(screen.getByText("0%")).toBeInTheDocument();
    expect(screen.getByText("Monsoon (Jun–Nov)")).toBeInTheDocument();
    expect(screen.getByText("25%")).toBeInTheDocument();
    expect(screen.getByText("+25% surge")).toBeInTheDocument();
    expect(screen.queryByText(/Likely Range \(95% Wilson CI\)/)).not.toBeInTheDocument();

    // Single-line provenance footer
    expect(
      screen.getByText("Sentinel-2 20m · AWS S3 read: 10.5ms · MVCC Hit"),
    ).toBeInTheDocument();

    // AI Voice Brief panel
    expect(screen.getByText("AI Voice Brief")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Listen to AI Brief/i }));

    await waitFor(() => {
      expect(
        screen.getByText("Seasonal Water Surge Near Pixel 688,488"),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("Cached · 60ms")).toBeInTheDocument();
    expect(screen.getByText("Monsoon 25.0% vs Dry 0.0%")).toBeInTheDocument();
    expect(
      screen.getByText("Verify stormwater outflow channels before monsoon peak."),
    ).toBeInTheDocument();

    const audioEl = document.querySelector("audio");
    expect(audioEl).not.toBeNull();
    expect(audioEl?.getAttribute("src")).toBe(
      "https://example.s3.us-west-2.amazonaws.com/brief_en.mp3",
    );

    fireEvent.play(audioEl!);
    expect(screen.getByText("Playing")).toBeInTheDocument();
    fireEvent.pause(audioEl!);
    expect(screen.queryByText("Playing")).not.toBeInTheDocument();

    // Switching language to हिन्दी auto-clears the English brief
    fireEvent.click(screen.getByRole("button", { name: "हिन्दी" }));
    expect(
      screen.queryByText("Seasonal Water Surge Near Pixel 688,488"),
    ).not.toBeInTheDocument();

    // Error state displays non-blocking alert banner
    fireEvent.click(screen.getByRole("button", { name: /Listen to AI Brief/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Upstream model error");
    });

    // Selecting a new pixel far from landmarks falls back to "Selected Bengaluru Plot" and clears error
    rerender(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(689, 490, {
          lat: 12.96,
          lon: 77.6,
          pixel_lat: 12.9601,
          pixel_lon: 77.6001,
          telemetry: {
            total_ms: 15.0,
            cog_read_ms: 13.2,
            mvcc_cache_hit: false,
            active_run_id: "bengaluru-20261219-103424",
            pixel_row: 689,
            pixel_col: 490,
          },
        })}
        isLoading={false}
        onFlyToNearestHotspot={() => {}}
      />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Selected Bengaluru Plot")).toBeInTheDocument();
    expect(
      screen.getByText("Sentinel-2 20m · AWS S3 read: 13.2ms · Live"),
    ).toBeInTheDocument();
  });

  it("keeps Evidence accordion collapsed by default, reveals 95% Wilson CI, 4-year chart & optical note on expand, and fires Compare Satellite callback", () => {
    const onCompareSatellite = vi.fn();
    const onFlyToNearestHotspot = vi.fn();

    const { rerender } = render(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(688, 488)}
        isLoading={false}
        onFlyToNearestHotspot={onFlyToNearestHotspot}
        onCompareSatellite={onCompareSatellite}
      />,
    );

    const toggleBtn = screen.getByRole("button", {
      name: /Satellite Evidence & 4-Year Trend/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

    // Evidence contents are hidden before expanding
    expect(
      screen.queryByText("Likely Range (95% Wilson CI)"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("2023–2026 Monsoon Trajectory"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/7\/28 passes/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Optical note:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cell r688, c488/)).not.toBeInTheDocument();

    // Expand Evidence accordion
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    // 4-year chart
    expect(screen.getByText("2023–2026 Monsoon Trajectory")).toBeInTheDocument();
    expect(
      screen.getByRole("img", {
        name: "2023 to 2026 yearly monsoon water frequency bar chart",
      }),
    ).toBeInTheDocument();

    // 95% Wilson CI + pass ratios + tooltip
    const ciTitle = screen.getByText("Likely Range (95% Wilson CI)");
    expect(ciTitle).toHaveAttribute(
      "title",
      "95% Wilson confidence interval across clear Sentinel-2 passes",
    );
    expect(screen.getByText("(7/28 passes)")).toBeInTheDocument();
    expect(screen.getByText("12.7–43.4%")).toHaveAttribute(
      "title",
      "95% Wilson confidence interval across clear Sentinel-2 passes",
    );
    expect(screen.getByText("(0/23 passes)")).toBeInTheDocument();
    expect(screen.getByText("0.0–14.3%")).toBeInTheDocument();

    // Surrounding 60m + raw 20m cell + clickable Nearest Flood Zone
    expect(screen.getByText("Surrounding 60m")).toBeInTheDocument();
    expect(screen.getByText("27.0%")).toBeInTheDocument();
    expect(screen.getByText("Cell r688, c488")).toBeInTheDocument();

    const hotspotBtn = screen.getByRole("button", {
      name: /Nearest Flood Zone · hotspot-09/i,
    });
    fireEvent.click(hotspotBtn);
    expect(onFlyToNearestHotspot).toHaveBeenCalledWith(
      12.935395,
      77.668964,
      "hotspot-09",
    );

    // Optical hyacinth & foam note
    expect(
      screen.getByText(
        "Optical note: Sentinel-2 tracks open surface water. Dense water hyacinth or lake foam can temporarily mask open water in some years—use Before / After Satellite above to inspect visually.",
      ),
    ).toBeInTheDocument();

    // Compare Dry vs. Monsoon callback
    fireEvent.click(
      screen.getByRole("button", {
        name: /Compare Dry vs\. Monsoon/i,
      }),
    );
    expect(onCompareSatellite).toHaveBeenCalledWith(12.936917, 77.66856);

    // Loading shimmer skeleton renders cleanly when switching coordinates
    rerender(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(688, 488)}
        isLoading={true}
        onFlyToNearestHotspot={onFlyToNearestHotspot}
        onCompareSatellite={onCompareSatellite}
      />,
    );
    expect(
      screen.getByRole("status", { name: "Loading plot hydrology report" }),
    ).toBeInTheDocument();
  });

  it("displays plain-English verdict headlines across all 5 risk classes", () => {
    const cases: Array<[RiskClass, string]> = [
      ["HIGH_SEASONAL_EXPANSION", "Hidden Monsoon Flood Risk"],
      ["PERMANENT_WATER", "Permanent Lake / Buffer Zone"],
      ["MODERATE_SEASONAL_WATER", "Moderate Monsoon Pooling"],
      ["LOW_SIGNAL_DRY", "Consistently Dry Ground"],
      ["INSUFFICIENT_DATA", "Cloud-Obscured Satellite View"],
    ];

    const { rerender } = render(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(688, 488, { risk_class: cases[0][0] })}
        isLoading={false}
        onFlyToNearestHotspot={() => {}}
      />,
    );

    for (const [riskClass, expectedHeadline] of cases) {
      rerender(
        <PinInspector
          isOpen={true}
          onToggleOpen={() => {}}
          queryResult={makeQueryResult(688, 488, { risk_class: riskClass })}
          isLoading={false}
          onFlyToNearestHotspot={() => {}}
        />,
      );
      expect(screen.getByText(expectedHeadline)).toBeInTheDocument();
    }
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
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify(runsPayload), { status: 200 }),
        ),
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
    expect(
      screen.getByText("S3 per-run_id memoization -> ~60ms warm S3 cache hit"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "System X-Ray Telemetry Details" }),
    ).toHaveAttribute("tabindex", "0");
  });

  it("traps keyboard Tab focus inside SystemXRayModal, restores focus on close, switches MapDock to swipe legend, and sets accessible marker labels", async () => {
    const triggerBtn = document.createElement("button");
    triggerBtn.textContent = "AWS X-Ray";
    document.body.appendChild(triggerBtn);
    triggerBtn.focus();

    const onClose = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            city: "bengaluru",
            active_run_id: "run-1",
            run_id: "run-1",
            serve_ms: 8.1,
            telemetry: {
              planned: 83,
              processed: 68,
              skipped_cloudy: 15,
              failed: 0,
              bands_saved_by_scl_pushdown: 45,
              archive_gb_scanned: 43.7,
              total_worker_seconds: 136,
              mean_worker_ms: 2430,
              concurrency: 50,
            },
            meta: { completed_at: "2026-12-19T10:35:05Z" },
          }),
          { status: 200 },
        ),
      ),
    );

    const { rerender, unmount } = render(
      <SystemXRayModal isOpen={true} onClose={onClose} />,
    );

    const refreshBtn = screen.getByRole("button", { name: "Refresh" });
    const closeBtn = screen.getByRole("button", {
      name: "Close System X-Ray modal",
    });
    const scrollRegion = screen.getByRole("region", {
      name: "System X-Ray Telemetry Details",
    });

    // Focus lands on Close button upon open
    expect(document.activeElement).toBe(closeBtn);
    await waitFor(() => {
      expect(refreshBtn).not.toBeDisabled();
    });
    const tableScrollRegion = screen.getByRole("region", {
      name: "Calibration verification table",
    });
    expect(scrollRegion).toHaveAttribute("tabindex", "0");
    expect(tableScrollRegion).toHaveAttribute("tabindex", "0");

    // Shift+Tab from first wraps to last; Tab from last wraps to first
    refreshBtn.focus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(tableScrollRegion);

    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(refreshBtn);

    // Escape closes and restores focus to trigger button on unmount/close
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<SystemXRayModal isOpen={false} onClose={onClose} />);
    expect(document.activeElement).toBe(triggerBtn);
    unmount();
    triggerBtn.remove();

    // MapDock in swipe mode hides risk dots and renders 1-line satellite legend
    render(
      <MapDock
        viewMode="swipe"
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
    expect(screen.queryByText("High Surge")).not.toBeInTheDocument();
    expect(
      screen.getByText("Left: Dry Apr 2025 · Right: Monsoon Oct 2026"),
    ).toBeInTheDocument();

    // Map markers include visible rank text in aria-label and target pin is aria-hidden
    const badge = createHotspotBadgeElement("#01", false);
    expect(badge.getAttribute("aria-label")).toBe("Flood Zone #01");
    expect(badge.textContent).toBe("#01");

    const pin = createTargetPinElement();
    expect(pin.getAttribute("aria-hidden")).toBe("true");
    expect(pin.getAttribute("role")).toBe("presentation");
  });

  it("opens printable Winter Inspection Report window and handles popup blockers gracefully", () => {
    const writtenDocs: string[] = [];
    const printSpy = vi.fn();
    const focusSpy = vi.fn();
    const fakeWin = {
      opener: window,
      document: {
        open: vi.fn(),
        write: vi.fn((html: string) => {
          writtenDocs.push(html);
        }),
        close: vi.fn(),
      },
      focus: focusSpy,
      print: printSpy,
    } as unknown as Window;

    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(fakeWin)
      .mockReturnValueOnce(null);

    render(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(688, 488)}
        isLoading={false}
        onFlyToNearestHotspot={() => {}}
      />,
    );

    const printBtn = screen.getByRole("button", {
      name: /Print Winter Report/i,
    });
    fireEvent.click(printBtn);

    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(fakeWin.opener).toBeNull();
    expect(writtenDocs[0]).toContain(
      "ZameenTime: Water Atlas — Winter Inspection Report",
    );
    expect(writtenDocs[0]).toContain("Bellandur Lake");
    expect(writtenDocs[0]).toContain("bengaluru-20261219-103424");
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(printSpy).toHaveBeenCalledTimes(1);

    // Blocked popup shows graceful status message
    fireEvent.click(printBtn);
    expect(
      screen.getByText(/Pop-up blocked by browser/i),
    ).toBeInTheDocument();
  });

  it("copies plot permalink and exports Winter Inspection Memo (.txt) with active persona & brief", async () => {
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
          new Response(JSON.stringify(makeExplainResponse("en")), {
            status: 200,
          }),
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

      // Switch to City Planner
      fireEvent.click(screen.getByRole("button", { name: "City Planner" }));
      expect(
        screen.getByText(/Prioritize storm-drain desilting/),
      ).toBeInTheDocument();

      // Copy Deep Link -> copies permalink and shows "Copied"
      fireEvent.click(screen.getByRole("button", { name: /Copy Deep Link/i }));
      await waitFor(() => {
        expect(screen.getByText("Copied")).toBeInTheDocument();
      });
      expect(writeTextMock).toHaveBeenCalledWith(
        `${window.location.origin}${window.location.pathname}?lat=12.936900&lon=77.668500&mode=swipe`,
      );

      // Generate AI Voice Brief (Live · 2.5s latency pill) then Export .txt -> shows "Saved"
      fireEvent.click(
        screen.getByRole("button", { name: /Listen to AI Brief/i }),
      );
      await waitFor(() => {
        expect(
          screen.getByText("Seasonal Water Surge Near Pixel 688,488"),
        ).toBeInTheDocument();
      });
      expect(screen.getByText("Live · 2.5s")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Export \.txt/i }));
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:zameentime-test");
      expect(screen.getByText("Saved")).toBeInTheDocument();

      const exportedText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(createdBlobs[0]);
      });
      expect(exportedText).toContain("Audience Persona   : City Planner");
      expect(exportedText).toContain("Hidden Monsoon Flood Risk");
      expect(exportedText).toContain("Seasonal Water Surge Near Pixel 688,488");
      expect(exportedText).toContain("bengaluru-20261219-103424");
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("sanitizes leaked enum tokens in rendered AI brief headline and summary", async () => {
    const resp = makeExplainResponse("en");
    resp.brief.headline = "Ulsoor Lake: Permanent water, FLAT_PERMANENT trend";
    resp.brief.summary = "100% monsoon across 26/26 passes with FLAT_PERMANENT.";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify(resp), { status: 200 }),
      ),
    );

    render(
      <PinInspector
        isOpen={true}
        onToggleOpen={() => {}}
        queryResult={makeQueryResult(442, 223, {
          lat: 12.9818,
          lon: 77.6203,
          pixel_lat: 12.9818,
          pixel_lon: 77.6203,
        })}
        isLoading={false}
        onFlyToNearestHotspot={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Listen to AI Brief/i }));
    await waitFor(() => {
      expect(
        screen.getByText("Ulsoor Lake: Permanent Water Basin (2023–2026)"),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        "100% monsoon across 26/26 passes with stable permanent water (2023–2026).",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/FLAT_PERMANENT/)).not.toBeInTheDocument();
  });
});
