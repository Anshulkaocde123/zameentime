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
    overlay_expires_in: 3600,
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
    hotspots: [],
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

describe("LocalitySearch & URL Permalink Sync", () => {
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

    const input = screen.getByRole("combobox", {
      name: /Search Bengaluru locality or paste coordinates/i,
    });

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

    const swipeBtn = screen.getByRole("button", { name: /RGB Curtain Swipe/i });
    expect(swipeBtn).toHaveAttribute("aria-pressed", "true");
    expect(atlasMapPropsLog[0]?.viewMode).toBe("swipe");
    expect(atlasMapPropsLog[0]?.flyTarget).toMatchObject({
      lat: 12.9784,
      lon: 77.6408,
    });

    unmount();
    atlasMapPropsLog.length = 0;
    fetchMock.mockClear();

    // Default load with no query params -> Bellandur Lake (12.9369, 77.6685) & heatmap
    window.history.replaceState(null, "", "/");
    render(<App />);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) =>
          String(call[0]).includes("lat=12.936900&lon=77.668500"),
        ),
      ).toBe(true);
    });

    const heatmapBtn = screen.getByRole("button", { name: /Atlas Heatmap/i });
    expect(heatmapBtn).toHaveAttribute("aria-pressed", "true");
    expect(atlasMapPropsLog[0]?.viewMode).toBe("heatmap");
    expect(atlasMapPropsLog[0]?.flyTarget).toBeNull();
  });
});
