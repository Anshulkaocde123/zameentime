import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Cpu,
  Layers,
  SplitSquareHorizontal,
  X,
} from "lucide-react";
import {
  AtlasApiError,
  OutOfBoundsError,
  fetchAtlas,
  queryPixel,
} from "./api/client";
import { AtlasMap, type FlyTarget } from "./components/AtlasMap";
import { LocalitySearch } from "./components/LocalitySearch";
import { MapDock } from "./components/MapDock";
import { PinInspector } from "./components/PinInspector";
import { SystemXRayModal } from "./components/SystemXRayModal";
import type {
  AtlasResponse,
  Hotspot,
  OverlayLayerKey,
  QueryResponse,
  ViewMode,
} from "./types/atlas";
import {
  DEFAULT_CALIBRATION_PRESETS,
  buildPlotPermalink,
  parseInitialUrlState,
} from "./utils/format";

const BELLANDUR_DEFAULT = DEFAULT_CALIBRATION_PRESETS[1]; // 12.9369, 77.6685

function getIsDesktopViewport(): boolean {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(min-width: 768px)").matches;
  }
  return true;
}

interface StarterStoryChip {
  key: string;
  label: string;
  lat: number;
  lon: number;
  dotClass: string;
}

const STARTER_STORY_CHIPS: StarterStoryChip[] = [
  {
    key: "bellandur",
    label: "Bellandur · Flood Risk",
    lat: 12.9369,
    lon: 77.6685,
    dotClass: "bg-rose-400",
  },
  {
    key: "ulsoor",
    label: "Ulsoor · Lake Zone",
    lat: 12.9818,
    lon: 77.6203,
    dotClass: "bg-blue-400",
  },
  {
    key: "indiranagar",
    label: "Indiranagar · Dry Safe",
    lat: 12.9784,
    lon: 77.6408,
    dotClass: "bg-emerald-400",
  },
];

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

  const [rightInspectorOpen, setRightInspectorOpen] = useState<boolean>(() =>
    getIsDesktopViewport(),
  );
  const [xrayOpen, setXrayOpen] = useState<boolean>(false);
  const [showOnboarding, setShowOnboarding] = useState<boolean>(true);

  const [queryResult, setQueryResult] = useState<QueryResponse | null>(null);
  const [queryLoading, setQueryLoading] = useState<boolean>(false);
  const [pinCoords, setPinCoords] = useState<{ lat: number; lon: number } | null>({
    lat: initialLat,
    lon: initialLon,
  });
  const [selectedChipKey, setSelectedChipKey] = useState<string | null>(
    hasInitialCoords ? null : "bellandur",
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

        if (lastValidPinRef.current) {
          setPinCoords(lastValidPinRef.current);
        }

        if (err instanceof OutOfBoundsError) {
          showToast(
            err.message ||
              "Clicked outside Bengaluru 25×25 km coverage area.",
          );
          return;
        }
        if (err instanceof AtlasApiError) {
          showToast(`Query failed (${err.code}): ${err.message}`);
          return;
        }
        showToast(
          err instanceof Error ? err.message : "Failed to query location report.",
        );
      }
    },
    [showToast, syncUrlPermalink],
  );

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
      setShowOnboarding(false);
      setSelectedChipKey(null);
      setSelectedHotspotId(null);
      if (getIsDesktopViewport()) {
        setRightInspectorOpen(true);
      }
      void runPixelQuery(lat, lon, true);
    },
    [runPixelQuery],
  );

  const handleSelectStarterChip = useCallback(
    (chip: StarterStoryChip) => {
      setShowOnboarding(false);
      setSelectedChipKey(chip.key);
      setSelectedHotspotId(null);
      if (getIsDesktopViewport()) {
        setRightInspectorOpen(true);
      }
      setFlyTarget({
        lat: chip.lat,
        lon: chip.lon,
        zoom: 13.8,
        nonce: Date.now(),
      });
      void runPixelQuery(chip.lat, chip.lon, true);
    },
    [runPixelQuery],
  );

  const handleSelectHotspotCoords = useCallback(
    (lat: number, lon: number, id: string) => {
      setShowOnboarding(false);
      setSelectedChipKey(null);
      setSelectedHotspotId(id);
      if (getIsDesktopViewport()) {
        setRightInspectorOpen(true);
      }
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
      setShowOnboarding(false);
      setSelectedChipKey(null);
      setSelectedHotspotId(null);
      if (getIsDesktopViewport()) {
        setRightInspectorOpen(true);
      }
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
    <main className="relative h-screen w-screen overflow-hidden bg-[#0A0C0F] text-[#F3F4F6]">
      {/* Top HUD Controls (rendered first in DOM for clean keyboard Tab order) */}
      <div className="pointer-events-none fixed inset-x-3 top-3 z-30 flex flex-col items-stretch gap-2 md:left-4 md:top-4 md:right-auto md:w-[348px] lg:static">
        {/* Top-Left Floating Command Card (includes AWS X-Ray inline on <768px) */}
        <section
          aria-label="ZameenTime search and starter locations"
          className="pointer-events-auto relative rounded-xl border border-white/[0.09] bg-[#12151A]/92 p-2.5 shadow-[0_8px_28px_rgba(0,0,0,0.45)] lg:fixed lg:left-4 lg:top-4 lg:z-30 lg:w-[348px] lg:p-3"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 rounded-xl backdrop-blur-md"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 md:flex md:items-baseline md:gap-2">
              <h1 className="font-heading text-sm font-bold tracking-tight text-[#F3F4F6]">
                ZameenTime
              </h1>
              <span className="block truncate text-[11px] font-medium text-[#9CA3AF] md:text-xs">
                Bengaluru Winter Flood Check
              </span>
            </div>

            <button
              type="button"
              onClick={() => setXrayOpen(true)}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-white/[0.09] bg-[#1A1F27] px-2.5 py-1 font-mono text-[11px] font-medium tabular-nums text-[#F3F4F6] transition hover:border-white/25 hover:bg-[#222832] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 md:fixed md:right-4 md:top-4 md:z-30 md:gap-2 md:bg-[#12151A]/92 md:px-3 md:py-1.5 md:text-xs md:shadow-[0_8px_24px_rgba(0,0,0,0.45)] md:backdrop-blur-md md:hover:bg-[#1A1F27]"
            >
              <Cpu className="h-3.5 w-3.5 text-[#9CA3AF]" />
              <span>
                {atlas ? `AWS X-Ray · ${atlas.serve_ms.toFixed(1)}ms` : "AWS X-Ray"}
              </span>
            </button>
          </div>

          <div className="mt-2 md:mt-2.5">
            <LocalitySearch onSelectLocation={handleSearchSelect} />
          </div>

          <div
            className="mt-2 flex flex-wrap items-center gap-1.5 md:mt-2.5"
            role="group"
            aria-label="Starter Bengaluru locations"
          >
            {STARTER_STORY_CHIPS.map((chip) => {
              const active = selectedChipKey === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => handleSelectStarterChip(chip)}
                  aria-pressed={active}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-1 text-[10.5px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 md:px-2.5 md:text-[11px] ${
                    active
                      ? "border-white/30 bg-[#252B36] text-[#F3F4F6]"
                      : "border-white/[0.09] bg-[#1A1F27] text-[#F3F4F6] hover:border-white/20 hover:bg-[#222832]"
                  }`}
                >
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${chip.dotClass}`} />
                  <span>{chip.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Mode Switch (in flow below Search Card on <1024px; top-center on >=1024px) */}
        <nav
          aria-label="Map visualization mode"
          className="pointer-events-auto flex self-start items-center rounded-full border border-white/[0.09] bg-[#12151A]/92 p-1 shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur-md lg:fixed lg:left-1/2 lg:top-4 lg:z-30 lg:-translate-x-1/2"
        >
          <button
            type="button"
            onClick={() => handleChangeViewMode("heatmap")}
            aria-pressed={viewMode === "heatmap"}
            className={`flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 md:px-3 md:py-1.5 md:text-xs ${
              viewMode === "heatmap"
                ? "bg-[#252B36] text-[#F3F4F6] ring-1 ring-white/15"
                : "text-[#9CA3AF] hover:text-[#F3F4F6]"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Flood Risk Map</span>
          </button>

          <button
            type="button"
            onClick={() => handleChangeViewMode("swipe")}
            aria-pressed={viewMode === "swipe"}
            className={`flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 md:px-3 md:py-1.5 md:text-xs ${
              viewMode === "swipe"
                ? "bg-[#252B36] text-[#F3F4F6] ring-1 ring-white/15"
                : "text-[#9CA3AF] hover:text-[#F3F4F6]"
            }`}
          >
            <SplitSquareHorizontal className="h-3.5 w-3.5" />
            <span>Before / After Satellite</span>
          </button>
        </nav>

        {/* First-Visit Onboarding Pill (directly below Mode Switch on >=1024px) */}
        {showOnboarding && !toast ? (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex items-center justify-between gap-2 rounded-full border border-white/[0.09] bg-[#12151A]/92 px-3 py-1 text-[11px] text-[#F3F4F6] shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur-md lg:fixed lg:left-1/2 lg:top-[68px] lg:z-30 lg:max-w-[calc(100vw-2rem)] lg:-translate-x-1/2 lg:whitespace-nowrap"
          >
            <span className="truncate">
              Click anywhere in Bengaluru or pick an area above to check 4-year monsoon risk
            </span>
            <button
              type="button"
              onClick={() => setShowOnboarding(false)}
              aria-label="Dismiss onboarding hint"
              className="shrink-0 cursor-pointer rounded-full p-0.5 text-[#9CA3AF] transition hover:bg-white/10 hover:text-[#F3F4F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
      </div>

      {/* Pixel Hydrology Inspector (Mobile bottom sheet / Desktop right panel) */}
      <PinInspector
        isOpen={rightInspectorOpen}
        onToggleOpen={() => setRightInspectorOpen((o) => !o)}
        queryResult={queryResult}
        isLoading={queryLoading}
        viewMode={viewMode}
        onFlyToNearestHotspot={handleSelectHotspotCoords}
        onCompareSatellite={(lat, lon) => {
          setFlyTarget({ lat, lon, zoom: 14.2, nonce: Date.now() });
          handleChangeViewMode("swipe");
        }}
      />

      {/* Bottom-Left Floating Map Dock (Legend, Layers Popover, 15 Flood Zones Popover) */}
      <MapDock
        viewMode={viewMode}
        layerVisibility={layerVisibility}
        onToggleLayer={handleToggleLayer}
        masterOpacity={masterOpacity}
        onOpacityChange={setMasterOpacity}
        hotspots={atlas?.hotspots ?? []}
        selectedHotspotId={selectedHotspotId}
        onSelectHotspot={handleSelectHotspot}
        dryScene={atlas?.summary?.clearest_dry_scene}
        monsoonScene={atlas?.summary?.clearest_monsoon_scene}
      />

      {/* Non-blocking Atlas Fetch Warning */}
      {atlasError ? (
        <div
          role="alert"
          className="fixed bottom-[132px] left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-rose-500/40 bg-[#12151A]/95 px-3.5 py-2 text-xs text-rose-200 shadow-2xl backdrop-blur-md md:bottom-16"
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
          className="fixed bottom-[132px] left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2.5 rounded-full border border-amber-400/40 bg-[#12151A]/95 px-4 py-2 text-xs text-amber-100 shadow-[0_12px_32px_rgba(0,0,0,0.65)] backdrop-blur-md md:bottom-auto md:top-[68px]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="ml-1 cursor-pointer rounded-full p-0.5 text-[#9CA3AF] transition hover:bg-white/10 hover:text-[#F3F4F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Full-bleed Editorial Cartography Canvas (last in DOM for clean Tab order) */}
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
        rightInspectorOpen={rightInspectorOpen}
      />

      {/* System X-Ray Modal */}
      <SystemXRayModal isOpen={xrayOpen} onClose={() => setXrayOpen(false)} />
    </main>
  );
}

export default App;
