import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BENGALURU_LOCALITIES,
  LocalitySearch,
  parseCoordinateInput,
} from "../components/LocalitySearch";

const atlasMapPropsLog: Array<{
  viewMode: string;
  flyTarget: { lat: number; lon: number; zoom?: number; nonce: number } | null;
}> = [];

vi.mock("../components/AtlasMap", () => ({
  AtlasMap: (props: {
    viewMode: string;
    flyTarget: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  }) => {
    atlasMapPropsLog.push({
      viewMode: props.viewMode,
      flyTarget: props.flyTarget,
    });
    return <div data-testid="mock-atlas-map" />;
  },
}));

import { App } from "../App";

function makeAtlasPayload() {
  return {
    city: "bengaluru",
    active_run_id: "bengaluru-20261219-123230",
    updated_at: "2026-12-19T12:32:57+00:00",
    serve_ms: 9.2,
    overlay_expires_in: 21600,
    overlay_corners: {
      top_left: [77.578, 13.062],
      top_right: [77.782, 13.062],
      bottom_right: [77.782, 12.878],
      bottom_left: [77.578, 12.878],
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
    calibration_points: {},
    summary: {
      run_id: "bengaluru-20261219-123230",
      city: "bengaluru",
      generated_at: "2026-12-19T12:32:57+00:00",
      planned: 83,
      processed: 68,
      skipped_cloudy: 15,
      failed: 0,
      bands_saved_by_scl_pushdown: 45,
      archive_gb_scanned: 43.7,
      total_worker_seconds: 136.0,
      mean_worker_ms: 2430,
    },
  };
}

function makeQueryPayload(lat: number, lon: number) {
  return {
    city: "bengaluru",
    lat,
    lon,
    pixel_lat: lat,
    pixel_lon: lon,
    monsoon_water_count: 0,
    monsoon_valid_count: 25,
    monsoon_freq: 0.0,
    monsoon_wilson_ci: [0.0, 0.1332],
    dry_water_count: 0,
    dry_valid_count: 22,
    dry_freq: 0.0,
    dry_wilson_ci: [0.0, 0.1487],
    seasonal_delta: 0.0,
    neighborhood_60m_mean_monsoon_freq: 0.0,
    yearly_monsoon: {
      "2023": { water: 0, valid: 6, freq: 0.0 },
      "2024": { water: 0, valid: 6, freq: 0.0 },
      "2025": { water: 0, valid: 6, freq: 0.0 },
      "2026": { water: 0, valid: 7, freq: 0.0 },
    },
    confidence_tier: "HIGH",
    risk_class: "LOW_SIGNAL_DRY",
    nearest_hotspot: null,
    telemetry: {
      total_ms: 11.4,
      cog_read_ms: 9.8,
      mvcc_cache_hit: true,
      active_run_id: "bengaluru-20261219-123230",
      pixel_row: 460,
      pixel_col: 335,
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  atlasMapPropsLog.length = 0;
  window.history.replaceState(null, "", "/");
});

describe("LocalitySearch, Floating Shell, & URL Permalink Sync", () => {
  it("contains 24 Bengaluru landmarks strictly inside the coverage grid and supports autocomplete + raw lat, lon", () => {
    expect(BENGALURU_LOCALITIES).toHaveLength(24);
    for (const loc of BENGALURU_LOCALITIES) {
      expect(loc.lat).toBeGreaterThanOrEqual(12.878);
      expect(loc.lat).toBeLessThanOrEqual(13.062);
      expect(loc.lon).toBeGreaterThanOrEqual(77.578);
      expect(loc.lon).toBeLessThanOrEqual(77.782);
    }

    expect(parseCoordinateInput("12.9369, 77.6685")).toEqual({
      lat: 12.9369,
      lon: 77.6685,
    });
    expect(parseCoordinateInput("bad, input")).toBeNull();

    const onSelect = vi.fn();
    render(<LocalitySearch onSelectLocation={onSelect} />);

    const input = screen.getByPlaceholderText(
      "Search a Bengaluru area, lake, or paste lat, lon...",
    );

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Indiranagar" } });
    expect(screen.getByText("Indiranagar")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(12.9784, 77.6408, "Indiranagar");

    fireEvent.change(input, { target: { value: "12.9369, 77.6685" } });
    expect(screen.getByText("Jump to coordinates")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith(12.9369, 77.6685);
  });

  it("hydrates ?lat=&lon=&mode=swipe on initial load, flies to the pin, and falls back to Bellandur Lake when absent", async () => {
    window.history.replaceState(
      null,
      "",
      "/?lat=12.9784&lon=77.6408&mode=swipe",
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/atlas")) {
        return new Response(JSON.stringify(makeAtlasPayload()), { status: 200 });
      }
      if (url.includes("/v1/query")) {
        const parsed = new URL(url);
        const lat = Number(parsed.searchParams.get("lat"));
        const lon = Number(parsed.searchParams.get("lon"));
        return new Response(JSON.stringify(makeQueryPayload(lat, lon)), {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) =>
          String(call[0]).includes("lat=12.978400&lon=77.640800"),
        ),
      ).toBe(true);
    });

    const swipeBtn = screen.getByRole("button", {
      name: /Before \/ After Satellite/i,
    });
    expect(swipeBtn).toHaveAttribute("aria-pressed", "true");
    expect(atlasMapPropsLog[0]?.viewMode).toBe("swipe");
    expect(atlasMapPropsLog[0]?.flyTarget).toMatchObject({
      lat: 12.9784,
      lon: 77.6408,
    });

    unmount();
    atlasMapPropsLog.length = 0;
    fetchMock.mockClear();

    // Default load with no query params -> Bellandur Lake (12.9369, 77.6685) & Flood Risk Map
    window.history.replaceState(null, "", "/");
    render(<App />);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) =>
          String(call[0]).includes("lat=12.936900&lon=77.668500"),
        ),
      ).toBe(true);
    });

    const heatmapBtn = screen.getByRole("button", { name: /Flood Risk Map/i });
    expect(heatmapBtn).toHaveAttribute("aria-pressed", "true");
    expect(atlasMapPropsLog[0]?.viewMode).toBe("heatmap");
    expect(atlasMapPropsLog[0]?.flyTarget).toBeNull();
  });

  it("renders floating command card starter chips, plain-English mode toggle, MapDock popovers, and onboarding dismissal", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/atlas")) {
        return new Response(JSON.stringify(makeAtlasPayload()), { status: 200 });
      }
      if (url.includes("/v1/query")) {
        const parsed = new URL(url);
        const lat = Number(parsed.searchParams.get("lat"));
        const lon = Number(parsed.searchParams.get("lon"));
        return new Response(JSON.stringify(makeQueryPayload(lat, lon)), {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    // Top-left command card header + AWS X-Ray pill
    expect(
      screen.getByText(
        "December Dry-Baseline Check · 2023–2026 Sentinel-2 (20m)",
      ),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("AWS X-Ray · 9.2ms")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: /Bellandur · Flood Risk/i }),
    ).toHaveAttribute("aria-pressed", "true");

    // First-visit onboarding pill appears initially
    expect(
      screen.getByText(
        "Click anywhere in Bengaluru or pick an area above to check 4-year monsoon risk",
      ),
    ).toBeInTheDocument();

    // Starter chips fly & query and auto-dismiss onboarding
    const ulsoorChip = screen.getByRole("button", { name: /Ulsoor · Lake Zone/i });
    const indiraChip = screen.getByRole("button", { name: /Indiranagar · Dry Safe/i });
    expect(
      screen.getByRole("button", { name: /Bellandur · Flood Risk/i }),
    ).toBeInTheDocument();

    fireEvent.click(ulsoorChip);
    expect(ulsoorChip).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: /Bellandur · Flood Risk/i }),
    ).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) =>
          String(call[0]).includes("lat=12.981800&lon=77.620300"),
        ),
      ).toBe(true);
    });
    expect(
      screen.queryByText(
        "Click anywhere in Bengaluru or pick an area above to check 4-year monsoon risk",
      ),
    ).not.toBeInTheDocument();

    fireEvent.click(indiraChip);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) =>
          String(call[0]).includes("lat=12.978400&lon=77.640800"),
        ),
      ).toBe(true);
    });

    // Mode toggle: Flood Risk Map <-> Before / After Satellite
    const swipeBtn = screen.getByRole("button", {
      name: /Before \/ After Satellite/i,
    });
    fireEvent.click(swipeBtn);
    expect(swipeBtn).toHaveAttribute("aria-pressed", "true");
    expect(atlasMapPropsLog.at(-1)?.viewMode).toBe("swipe");

    const riskMapBtn = screen.getByRole("button", { name: /Flood Risk Map/i });
    fireEvent.click(riskMapBtn);
    expect(riskMapBtn).toHaveAttribute("aria-pressed", "true");

    // MapDock popovers start closed and open cleanly on click
    expect(screen.queryByText("Overlay Opacity")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Layers$/i }));
    expect(screen.getByText("Overlay Opacity")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /1 Flood Zone/i }));
    expect(screen.queryByText("Overlay Opacity")).not.toBeInTheDocument();
    expect(screen.getByText("42.50 ha")).toBeInTheDocument();

    // Selecting a hotspot queries it and closes the popover
    fireEvent.click(screen.getByText("42.50 ha"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) =>
          String(call[0]).includes("lat=12.935000&lon=77.669000"),
        ),
      ).toBe(true);
    });
    expect(screen.queryByText("42.50 ha")).not.toBeInTheDocument();

    // Verify semantic landmarks and HUD -> map DOM Tab order
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(
      screen.getByRole("complementary", { name: "Location Water Report" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Map controls" }),
    ).toBeInTheDocument();
    const searchInput = screen.getByRole("combobox", {
      name: /Search Bengaluru locality/i,
    });
    const mapEl = screen.getByTestId("mock-atlas-map");
    expect(
      Boolean(
        searchInput.compareDocumentPosition(mapEl) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  it("defaults PinInspector to collapsed bottom bar on mobile (<768px) and expands on demand", async () => {
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("min-width: 768px") ? false : false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/atlas")) {
        return new Response(JSON.stringify(makeAtlasPayload()), { status: 200 });
      }
      if (url.includes("/v1/query")) {
        const parsed = new URL(url);
        const lat = Number(parsed.searchParams.get("lat"));
        const lon = Number(parsed.searchParams.get("lon"));
        return new Response(JSON.stringify(makeQueryPayload(lat, lon)), {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      render(<App />);
      await waitFor(() => {
        expect(screen.getByText("Bellandur Lake")).toBeInTheDocument();
      });

      // Collapsed bottom bar shows 1-line verdict and Expand Report button
      const expandBtn = screen.getByRole("button", {
        name: /Expand Report/i,
      });
      expect(expandBtn).toBeInTheDocument();
      expect(screen.queryByText("Renting / Buying")).not.toBeInTheDocument();

      // Clicking Expand opens the mobile modal bottom drawer with backdrop
      fireEvent.click(expandBtn);
      const mobileDialog = screen.getByRole("dialog", {
        name: "Location Water Report",
      });
      expect(mobileDialog).toHaveAttribute("aria-modal", "true");
      expect(screen.getByTestId("pin-inspector-backdrop")).toBeInTheDocument();
      expect(screen.getByText("Renting / Buying")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Close water report" }),
      ).toBeInTheDocument();

      // Clicking backdrop collapses the mobile drawer back to summary bar
      fireEvent.click(screen.getByTestId("pin-inspector-backdrop"));
      expect(
        screen.queryByRole("dialog", { name: "Location Water Report" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Expand Report/i }),
      ).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: origMatchMedia,
      });
    }
  });
});
