import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Cpu, Layers, SplitSquareHorizontal, X } from "lucide-react";
import {
  AtlasApiError,
  OutOfBoundsError,
  fetchAtlas,
  queryPixel,
} from "./api/client";
import { AtlasMap, type FlyTarget } from "./components/AtlasMap";
import { LeftSidebar } from "./components/LeftSidebar";
import { LocalitySearch } from "./components/LocalitySearch";
import { PinInspector } from "./components/PinInspector";
import { SystemXRayModal } from "./components/SystemXRayModal";
import type {
  AtlasResponse,
  CalibrationPreset,
  Hotspot,
  OverlayLayerKey,
  QueryResponse,
  ViewMode,
} from "./types/atlas";
import {
  DEFAULT_CALIBRATION_PRESETS,
  buildCalibrationPresets,
  buildPlotPermalink,
  parseInitialUrlState,
} from "./utils/format";

const BELLANDUR_DEFAULT = DEFAULT_CALIBRATION_PRESETS[1]; // 12.9369, 77.6685

export function App() {
  const initialUrl = useMemo(
    () =>
      parseInitialUrlState(
        typeof window !== "undefined" ? window.location.search : "",
      ),
    [],
  );
  const hasInitialCoords = initialUrl.lat !== null && initialUrl.lon !== null;
  const initialLat = hasInitialCoords ? initialUrl.lat! : BELLANDUR_DEFAULT.lat;
  const initialLon = hasInitialCoords ? initialUrl.lon! : BELLANDUR_DEFAULT.lon;

  const [atlas, setAtlas] = useState<AtlasResponse | null>(null);
  const [atlasError, setAtlasError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>(initialUrl.mode);
  const viewModeRef = useRef<ViewMode>(initialUrl.mode);
  viewModeRef.current = viewMode;
  const [layerVisibility, setLayerVisibility] = useState<
    Record<OverlayLayerKey, boolean>
  >({
    seasonal_expansion: true,
    permanent_water: true,
    insufficient_data: false,
  });
  const [masterOpacity, setMasterOpacity] = useState<number>(85);

  const [leftSidebarOpen, setLeftSidebarOpen] = useState<boolean>(true);
  const [rightInspectorOpen, setRightInspectorOpen] = useState<boolean>(true);
  const [xrayOpen, setXrayOpen] = useState<boolean>(false);

  const [queryResult, setQueryResult] = useState<QueryResponse | null>(null);
  const [queryLoading, setQueryLoading] = useState<boolean>(false);
  const [pinCoords, setPinCoords] = useState<{ lat: number; lon: number } | null>({
    lat: initialLat,
    lon: initialLon,
  });
  const [selectedPresetKey, setSelectedPresetKey] = useState<string | null>(
    hasInitialCoords ? null : BELLANDUR_DEFAULT.key,
  );
  const [selectedHotspotId, setSelectedHotspotId] = useState<string | null>(null);
  const [flyTarget, setFlyTarget] = useState<FlyTarget | null>(() =>
    hasInitialCoords
      ? { lat: initialLat, lon: initialLon, zoom: 13.8, nonce: 1 }
      : null,
  );

  const [toast, setToast] = useState<{ id: number; message: string } | null>(null);

  const queryAbortRef = useRef<AbortController | null>(null);
  const lastValidPinRef = useRef<{ lat: number; lon: number } | null>(null);

  const syncUrlPermalink = useCallback(
    (lat: number, lon: number, mode: ViewMode) => {
      if (typeof window === "undefined" || !window.history?.replaceState) return;
      const nextUrl = buildPlotPermalink(lat, lon, mode);
      window.history.replaceState(null, "", nextUrl);
    },
    [],
  );

  const showToast = useCallback((message: string) => {
    setToast({ id: Date.now(), message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast((curr) => (curr && curr.id === toast.id ? null : curr));
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const runPixelQuery = useCallback(
    async (lat: number, lon: number, syncUrl = false) => {
      queryAbortRef.current?.abort();
      const controller = new AbortController();
      queryAbortRef.current = controller;

      setQueryLoading(true);
      setPinCoords({ lat, lon });

      try {
        const res = await queryPixel(lat, lon, "bengaluru", controller.signal);
        if (controller.signal.aborted) return;

        const snapped = { lat: res.pixel_lat, lon: res.pixel_lon };
        lastValidPinRef.current = snapped;
        setPinCoords(snapped);
        setQueryResult(res);
        setQueryLoading(false);
        if (syncUrl) {
          syncUrlPermalink(res.lat, res.lon, viewModeRef.current);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setQueryLoading(false);

        // Preserve the last valid pin on error / out-of-bounds.
        if (lastValidPinRef.current) {
          setPinCoords(lastValidPinRef.current);
        }

        if (err instanceof OutOfBoundsError) {
          showToast(
            err.message ||
              "Clicked outside Bengaluru 25×25 km sentinel coverage grid.",
          );
          return;
        }
        if (err instanceof AtlasApiError) {
          showToast(`Query failed (${err.code}): ${err.message}`);
          return;
        }
        showToast(
          err instanceof Error ? err.message : "Failed to query pixel telemetry.",
        );
      }
    },
    [showToast, syncUrlPermalink],
  );

  // Initial load: fetch Atlas metadata + query URL permalink pin (or Bellandur default).
  useEffect(() => {
    const controller = new AbortController();
    fetchAtlas("bengaluru", controller.signal)
      .then((data) => {
        setAtlas(data);
        setAtlasError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setAtlasError(
          err instanceof Error ? err.message : "Failed to load Water Atlas metadata.",
        );
      });

    void runPixelQuery(initialLat, initialLon, hasInitialCoords);

    return () => {
      controller.abort();
      queryAbortRef.current?.abort();
    };
  }, [hasInitialCoords, initialLat, initialLon, runPixelQuery]);

  const calibrationPresets = useMemo(
    () => buildCalibrationPresets(atlas?.calibration_points),
    [atlas?.calibration_points],
  );

  const handleToggleLayer = useCallback((key: OverlayLayerKey) => {
    setLayerVisibility((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleChangeViewMode = useCallback(
    (nextMode: ViewMode) => {
      setViewMode(nextMode);
      const activePin = lastValidPinRef.current ?? pinCoords;
      if (activePin) {
        syncUrlPermalink(activePin.lat, activePin.lon, nextMode);
      }
    },
    [pinCoords, syncUrlPermalink],
  );

  const handleMapClick = useCallback(
    (lat: number, lon: number) => {
      setSelectedPresetKey(null);
      setSelectedHotspotId(null);
      setRightInspectorOpen(true);
      void runPixelQuery(lat, lon, true);
    },
    [runPixelQuery],
  );

  const handleSelectPreset = useCallback(
    (preset: CalibrationPreset) => {
      setSelectedPresetKey(preset.key);
      setSelectedHotspotId(null);
      setRightInspectorOpen(true);
      setFlyTarget({
        lat: preset.lat,
        lon: preset.lon,
        zoom: 13.8,
        nonce: Date.now(),
      });
      void runPixelQuery(preset.lat, preset.lon, true);
    },
    [runPixelQuery],
  );

  const handleSelectHotspotCoords = useCallback(
    (lat: number, lon: number, id: string) => {
      setSelectedPresetKey(null);
      setSelectedHotspotId(id);
      setRightInspectorOpen(true);
      setFlyTarget({
        lat,
        lon,
        zoom: 14.2,
        nonce: Date.now(),
      });
      void runPixelQuery(lat, lon, true);
    },
    [runPixelQuery],
  );

  const handleSearchSelect = useCallback(
    (lat: number, lon: number) => {
      setSelectedPresetKey(null);
      setSelectedHotspotId(null);
      setRightInspectorOpen(true);
      setFlyTarget({
        lat,
        lon,
        zoom: 14.0,
        nonce: Date.now(),
      });
      void runPixelQuery(lat, lon, true);
    },
    [runPixelQuery],
  );

  const handleSelectHotspot = useCallback(
    (hs: Hotspot) => {
      handleSelectHotspotCoords(hs.centroid_lat, hs.centroid_lon, hs.id);
    },
    [handleSelectHotspotCoords],
  );

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#060911] text-slate-100">
      {/* Full-bleed Map Canvas */}
      <AtlasMap
        atlas={atlas}
        viewMode={viewMode}
        layerVisibility={layerVisibility}
        masterOpacity={masterOpacity}
        pinCoords={pinCoords}
        selectedHotspotId={selectedHotspotId}
        flyTarget={flyTarget}
        onMapClick={handleMapClick}
        onHotspotSelect={handleSelectHotspotCoords}
        leftSidebarOpen={leftSidebarOpen}
        rightInspectorOpen={rightInspectorOpen}
      />

      {/* Top Mission-Control Header Bar */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex h-14 items-center justify-between gap-2 px-4">
        {/* Left status indicator */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-2 rounded-full border border-slate-800/90 bg-slate-950/85 px-3 py-1.5 shadow-lg backdrop-blur-md">
          <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]" />
          <span className="text-xs font-semibold tracking-tight text-slate-100">
            ZameenTime
          </span>
          <span className="hidden text-xs text-slate-500 xl:inline">·</span>
          <span className="hidden font-mono text-[11px] text-slate-400 xl:inline">
            Bengaluru 25×25 km · us-west-2
          </span>
        </div>

        {/* Bengaluru Locality & Coordinate Search */}
        <LocalitySearch onSelectLocation={handleSearchSelect} />

        {/* Center Mode Pill Toggle */}
        <nav
          aria-label="Map visualization mode"
          className="pointer-events-auto flex shrink-0 items-center rounded-full border border-slate-700/85 bg-slate-950/90 p-1 shadow-[0_12px_32px_rgba(0,0,0,0.65)] backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={() => handleChangeViewMode("heatmap")}
            aria-pressed={viewMode === "heatmap"}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition ${
              viewMode === "heatmap"
                ? "bg-cyan-500/20 text-cyan-200 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.5)]"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Atlas Heatmap</span>
          </button>

          <button
            type="button"
            onClick={() => handleChangeViewMode("swipe")}
            aria-pressed={viewMode === "swipe"}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition ${
              viewMode === "swipe"
                ? "bg-cyan-500/20 text-cyan-200 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.5)]"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <SplitSquareHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">RGB Curtain Swipe</span>
          </button>
        </nav>

        {/* Right System X-Ray Trigger */}
        <button
          type="button"
          onClick={() => setXrayOpen(true)}
          className="pointer-events-auto flex shrink-0 items-center gap-2 rounded-full border border-cyan-500/45 bg-slate-950/90 px-3 py-1.5 text-xs font-semibold text-cyan-200 shadow-[0_0_20px_rgba(34,211,238,0.16)] backdrop-blur-md transition hover:border-cyan-400 hover:bg-cyan-500/15"
        >
          <Cpu className="h-3.5 w-3.5 text-cyan-400" />
          <span className="hidden md:inline">System X-Ray</span>
          {atlas ? (
            <span className="hidden rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 lg:inline">
              {atlas.serve_ms.toFixed(1)} ms
            </span>
          ) : null}
        </button>
      </header>

      {/* Left Control Rail */}
      <LeftSidebar
        isOpen={leftSidebarOpen}
        onToggleOpen={() => setLeftSidebarOpen((o) => !o)}
        activeRunId={atlas?.active_run_id ?? null}
        concurrency={50}
        viewMode={viewMode}
        layerVisibility={layerVisibility}
        onToggleLayer={handleToggleLayer}
        masterOpacity={masterOpacity}
        onOpacityChange={setMasterOpacity}
        presets={calibrationPresets}
        selectedPresetKey={selectedPresetKey}
        onSelectPreset={handleSelectPreset}
        hotspots={atlas?.hotspots ?? []}
        selectedHotspotId={selectedHotspotId}
        onSelectHotspot={handleSelectHotspot}
      />

      {/* Right Pixel Hydrology Inspector */}
      <PinInspector
        isOpen={rightInspectorOpen}
        onToggleOpen={() => setRightInspectorOpen((o) => !o)}
        queryResult={queryResult}
        isLoading={queryLoading}
        viewMode={viewMode}
        onFlyToNearestHotspot={handleSelectHotspotCoords}
      />

      {/* Non-blocking Atlas Fetch Warning */}
      {atlasError ? (
        <div
          role="alert"
          className="fixed bottom-16 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-rose-500/50 bg-slate-950/95 px-3.5 py-2 text-xs text-rose-200 shadow-2xl backdrop-blur-md"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{atlasError}</span>
        </div>
      ) : null}

      {/* Non-blocking Out-of-Bounds / Query Toast */}
      {toast ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 z-40 flex max-w-md -translate-x-1/2 items-center gap-2.5 rounded-full border border-amber-400/50 bg-slate-950/95 px-4 py-2 text-xs text-amber-100 shadow-[0_12px_36px_rgba(0,0,0,0.75)] backdrop-blur-xl"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="ml-1 rounded-full p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* System X-Ray Modal */}
      <SystemXRayModal isOpen={xrayOpen} onClose={() => setXrayOpen(false)} />
    </div>
  );
}

export default App;
