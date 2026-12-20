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
import {
  ACTIVE_PILL_STYLE,
  GLASS_PANEL_BASE,
  GLASS_PANEL_SURFACE,
  GLASS_POPOVER_SURFACE,
  INACTIVE_PILL_STYLE,
  INACTIVE_SEGMENT_STYLE,
  TACTILE_BTN,
} from "./utils/uiStyles";

const BELLANDUR_DEFAULT = DEFAULT_CALIBRATION_PRESETS[1]; // 12.9369, 77.6685
const PRESET_MATCH_TOLERANCE_DEG = 0.005;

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
  dotRingClass: string;
}

const STARTER_STORY_CHIPS: StarterStoryChip[] = [
  {
    key: "bellandur",
    label: "Bellandur · Flood Risk",
    lat: 12.9369,
    lon: 77.6685,
    dotClass: "bg-rose-400",
    dotRingClass: "ring-2 ring-rose-400/35",
  },
  {
    key: "ulsoor",
    label: "Ulsoor · Lake Zone",
    lat: 12.9818,
    lon: 77.6203,
    dotClass: "bg-blue-400",
    dotRingClass: "ring-2 ring-blue-400/35",
  },
  {
    key: "indiranagar",
    label: "Indiranagar · Dry Safe",
    lat: 12.9784,
    lon: 77.6408,
    dotClass: "bg-emerald-400",
    dotRingClass: "ring-2 ring-emerald-400/35",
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

  const activeStarterChipKey = useMemo(() => {
    const target =
      pinCoords ??
      (queryResult ? { lat: queryResult.lat, lon: queryResult.lon } : null);
    if (!target) return selectedChipKey;
    const matched = STARTER_STORY_CHIPS.find(
      (chip) =>
        Math.abs(target.lat - chip.lat) <= PRESET_MATCH_TOLERANCE_DEG &&
        Math.abs(target.lon - chip.lon) <= PRESET_MATCH_TOLERANCE_DEG,
    );
    return matched ? matched.key : null;
  }, [pinCoords, queryResult, selectedChipKey]);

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
          className={`pointer-events-auto relative rounded-2xl p-2.5 lg:fixed lg:left-4 lg:top-4 lg:z-30 lg:w-[348px] lg:p-3 ${GLASS_PANEL_BASE}`}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 rounded-2xl backdrop-blur-md"
          />
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-heading text-sm font-bold tracking-tight text-[#F3F4F6]">
              ZameenTime
            </h1>

            <button
              type="button"
              onClick={() => setXrayOpen(true)}
              className={`flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.09] bg-[#1A1F27] px-2.5 py-1 font-mono text-[11px] font-medium tabular-nums text-[#F3F4F6] hover:border-white/[0.18] hover:bg-[#222832] md:fixed md:right-4 md:top-4 md:z-30 md:gap-2 md:bg-[#12151A]/92 md:px-3 md:py-1.5 md:text-xs md:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_8px_24px_rgba(0,0,0,0.45)] md:backdrop-blur-md md:hover:bg-[#1A1F27] ${TACTILE_BTN}`}
            >
              <Cpu
                className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                {atlas ? `AWS X-Ray · ${atlas.serve_ms.toFixed(1)}ms` : "AWS X-Ray"}
              </span>
            </button>
          </div>
          <p className="mt-0.5 text-[10.5px] font-medium tracking-tight text-[#9CA3AF] md:text-[11px]">
            December Dry-Baseline Check · 2023–2026 Sentinel-2 (20m)
          </p>

          <div className="mt-2 md:mt-2.5">
            <LocalitySearch onSelectLocation={handleSearchSelect} />
          </div>

          <div
            className="mt-2 flex flex-wrap items-center gap-1.5 md:mt-2.5"
            role="group"
            aria-label="Starter Bengaluru locations"
          >
            {STARTER_STORY_CHIPS.map((chip) => {
              const active = activeStarterChipKey === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => handleSelectStarterChip(chip)}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-medium md:text-[11px] ${TACTILE_BTN} ${
                    active
                      ? `${ACTIVE_PILL_STYLE} ring-1 ring-white/20`
                      : INACTIVE_PILL_STYLE
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${chip.dotClass} ${
                      active ? chip.dotRingClass : ""
                    }`}
                  />
                  <span>{chip.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Mode Switch (in flow below Search Card on <1024px; top-center on >=1024px) */}
        <nav
          aria-label="Map visualization mode"
          className={`pointer-events-auto flex self-start items-center gap-1 rounded-full p-1 lg:fixed lg:left-1/2 lg:top-4 lg:z-30 lg:-translate-x-1/2 ${GLASS_PANEL_SURFACE}`}
        >
          <button
            type="button"
            onClick={() => handleChangeViewMode("heatmap")}
            aria-pressed={viewMode === "heatmap"}
            className={`flex min-h-[40px] items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium md:min-h-0 md:text-xs ${TACTILE_BTN} ${
              viewMode === "heatmap" ? ACTIVE_PILL_STYLE : INACTIVE_SEGMENT_STYLE
            }`}
          >
            <Layers
              className="h-3.5 w-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Flood Risk Map</span>
          </button>

          <button
            type="button"
            onClick={() => handleChangeViewMode("swipe")}
            aria-pressed={viewMode === "swipe"}
            className={`flex min-h-[40px] items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium md:min-h-0 md:text-xs ${TACTILE_BTN} ${
              viewMode === "swipe" ? ACTIVE_PILL_STYLE : INACTIVE_SEGMENT_STYLE
            }`}
          >
            <SplitSquareHorizontal
              className="h-3.5 w-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Before / After Satellite</span>
          </button>
        </nav>

        {/* First-Visit Onboarding Pill (directly below Mode Switch on >=1024px) */}
        {showOnboarding && !toast ? (
          <div
            role="status"
            aria-live="polite"
            className={`pointer-events-auto flex items-center justify-between gap-2 rounded-full px-3 py-1 text-[11px] text-[#F3F4F6] lg:fixed lg:left-1/2 lg:top-[68px] lg:z-30 lg:max-w-[calc(100vw-2rem)] lg:-translate-x-1/2 lg:whitespace-nowrap ${GLASS_PANEL_SURFACE}`}
          >
            <span className="truncate">
              Click anywhere in Bengaluru or pick an area above to check 4-year monsoon risk
            </span>
            <button
              type="button"
              onClick={() => setShowOnboarding(false)}
              aria-label="Dismiss onboarding hint"
              className={`shrink-0 rounded-full p-0.5 text-[#9CA3AF] hover:bg-white/10 hover:text-white ${TACTILE_BTN}`}
            >
              <X className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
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
          className={`fixed bottom-[132px] left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-2xl border border-rose-500/40 bg-[#12151A]/95 px-3.5 py-2 text-xs text-rose-200 shadow-2xl backdrop-blur-md md:bottom-16`}
        >
          <AlertTriangle
            className="h-4 w-4 shrink-0 text-rose-400"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{atlasError}</span>
        </div>
      ) : null}

      {/* Non-blocking Out-of-Bounds / Query Toast */}
      {toast ? (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-[132px] left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2.5 rounded-full border-amber-400/40 px-4 py-2 text-xs text-amber-100 md:bottom-auto md:top-[68px] ${GLASS_POPOVER_SURFACE}`}
        >
          <AlertTriangle
            className="h-4 w-4 shrink-0 text-amber-400"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className={`ml-1 rounded-full p-0.5 text-[#9CA3AF] hover:bg-white/10 hover:text-white ${TACTILE_BTN}`}
          >
            <X className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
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
