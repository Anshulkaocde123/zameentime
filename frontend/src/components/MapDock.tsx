import { useEffect, useRef, useState } from "react";
import { Flame, Layers, SlidersHorizontal } from "lucide-react";
import type {
  Hotspot,
  OverlayLayerKey,
  SceneMetadata,
  ViewMode,
} from "../types/atlas";
import {
  formatSceneBadgeLabel,
  formatSignedDeltaPercent,
} from "../utils/format";

interface MapDockProps {
  viewMode: ViewMode;
  layerVisibility: Record<OverlayLayerKey, boolean>;
  onToggleLayer: (key: OverlayLayerKey) => void;
  masterOpacity: number;
  onOpacityChange: (value: number) => void;
  hotspots: Hotspot[];
  selectedHotspotId: string | null;
  onSelectHotspot: (hotspot: Hotspot) => void;
  dryScene?: SceneMetadata | null;
  monsoonScene?: SceneMetadata | null;
}

type ActivePopover = "layers" | "hotspots" | null;

const LAYER_ITEMS: Array<{
  key: OverlayLayerKey;
  label: string;
  swatchClass: string;
}> = [
  {
    key: "seasonal_expansion",
    label: "Monsoon Water Surge (+12%+)",
    swatchClass: "bg-gradient-to-r from-cyan-400 via-amber-400 to-rose-500",
  },
  {
    key: "permanent_water",
    label: "Permanent Water",
    swatchClass: "bg-[#2563EB]",
  },
  {
    key: "insufficient_data",
    label: "Cloud-Obscured Areas",
    swatchClass: "bg-[#6B7280]",
  },
];

export function MapDock({
  viewMode,
  layerVisibility,
  onToggleLayer,
  masterOpacity,
  onOpacityChange,
  hotspots,
  selectedHotspotId,
  onSelectHotspot,
  dryScene,
  monsoonScene,
}: MapDockProps) {
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const rootRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!activePopover) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setActivePopover(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActivePopover(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activePopover]);

  const hotspotCountLabel = hotspots.length > 0 ? hotspots.length : 15;
  const dryLegendLabel = formatSceneBadgeLabel(dryScene, "Dry Apr 2025").replace(
    " · ",
    " ",
  );
  const monsoonLegendLabel = formatSceneBadgeLabel(
    monsoonScene,
    "Monsoon Oct 2026",
  ).replace(" · ", " ");

  return (
    <nav
      ref={rootRef}
      aria-label="Map controls"
      className="fixed bottom-[76px] left-3 z-30 max-w-[calc(100vw-1.5rem)] md:bottom-4 md:left-4 md:max-w-[calc(100vw-2rem)]"
    >
      {/* Layers Upward Popover */}
      {activePopover === "layers" ? (
        <div
          role="dialog"
          aria-label="Map layers and opacity"
          className="absolute bottom-full left-0 mb-2 w-72 rounded-xl border border-white/[0.09] bg-[#12151A]/95 p-3 shadow-[0_16px_40px_rgba(0,0,0,0.65)] backdrop-blur-md"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-heading text-xs font-semibold text-[#F3F4F6]">
              Map Layers
            </span>
            {viewMode === "swipe" ? (
              <span className="rounded bg-[#1A1F27] px-1.5 py-0.5 text-[10px] font-medium text-[#9CA3AF]">
                Satellite compare active
              </span>
            ) : null}
          </div>

          <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-white/[0.07] bg-[#1A1F27]/70 px-2.5 py-1.5 text-[10.5px] font-medium text-[#F3F4F6] sm:hidden">
            {viewMode === "swipe" ? (
              <span className="inline-flex items-center gap-1.5 text-[#D1D5DB]">
                <span className="h-2 w-2 rounded-full bg-amber-400" />
                <span>
                  Left: {dryLegendLabel} · Right: {monsoonLegendLabel}
                </span>
              </span>
            ) : (
              <>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-amber-400" />
                  <span>Moderate</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-rose-400" />
                  <span>High Surge</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-blue-500" />
                  <span>Permanent</span>
                </span>
              </>
            )}
          </div>

          <div className="space-y-1.5">
            {LAYER_ITEMS.map((item) => {
              const checked = layerVisibility[item.key];
              return (
                <button
                  key={item.key}
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  disabled={viewMode === "swipe"}
                  onClick={() => onToggleLayer(item.key)}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-lg border px-2.5 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
                    viewMode === "swipe"
                      ? "cursor-not-allowed border-white/[0.06] bg-[#1A1F27]/40 opacity-50"
                      : checked
                        ? "border-white/15 bg-[#1A1F27] hover:border-white/25"
                        : "border-white/[0.06] bg-[#1A1F27]/50 hover:border-white/15"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2 pr-2">
                    <span
                      className={`inline-block h-2.5 w-5 shrink-0 rounded-sm ${item.swatchClass}`}
                    />
                    <span className="truncate text-xs font-medium text-[#F3F4F6]">
                      {item.label}
                    </span>
                  </div>
                  <span
                    className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
                      checked ? "bg-[#F3F4F6]" : "bg-[#374151]"
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full shadow transition ${
                        checked
                          ? "translate-x-3.5 bg-[#0A0C0F]"
                          : "translate-x-0.5 bg-[#F3F4F6]"
                      }`}
                    />
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-2.5 rounded-lg border border-white/[0.09] bg-[#1A1F27] px-2.5 py-2">
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1.5 font-medium text-[#F3F4F6]">
                <SlidersHorizontal className="h-3 w-3 text-[#9CA3AF]" />
                <span>Overlay Opacity</span>
              </span>
              <span className="font-mono tabular-nums text-[#F3F4F6]">
                {masterOpacity}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={masterOpacity}
              disabled={viewMode === "swipe"}
              onChange={(e) => onOpacityChange(Number(e.target.value))}
              aria-label="Overlay Opacity"
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-[#374151] accent-[#F3F4F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-not-allowed disabled:opacity-45"
            />
          </div>
        </div>
      ) : null}

      {/* 15 Flood Zones Upward Popover */}
      {activePopover === "hotspots" ? (
        <div
          role="dialog"
          aria-label="Top 15 seasonal flood zones"
          className="absolute bottom-full left-0 mb-2 w-76 rounded-xl border border-white/[0.09] bg-[#12151A]/95 p-3 shadow-[0_16px_40px_rgba(0,0,0,0.65)] backdrop-blur-md"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-heading text-xs font-semibold text-[#F3F4F6]">
              Top {hotspotCountLabel} Flood Zones
            </span>
            <span className="font-mono text-[10px] tabular-nums text-[#9CA3AF]">
              Area · Surge
            </span>
          </div>

          {hotspots.length === 0 ? (
            <div className="rounded-lg border border-white/[0.06] bg-[#1A1F27] px-3 py-4 text-center text-xs text-[#9CA3AF]">
              Loading discovered flood zones…
            </div>
          ) : (
            <div className="zt-scroll max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
              {hotspots.map((hs, idx) => {
                const rank = `#${String(idx + 1).padStart(2, "0")}`;
                const active = selectedHotspotId === hs.id;
                return (
                  <button
                    key={hs.id}
                    type="button"
                    onClick={() => {
                      onSelectHotspot(hs);
                      setActivePopover(null);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg border px-2.5 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
                      active
                        ? "border-white/30 bg-[#252B36] text-[#F3F4F6]"
                        : "border-white/[0.07] bg-[#1A1F27] text-[#F3F4F6] hover:border-white/20 hover:bg-[#222832]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ${
                          active
                            ? "bg-[#F3F4F6] text-[#0A0C0F]"
                            : "bg-[#12151A] text-[#F3F4F6]"
                        }`}
                      >
                        {rank}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-medium tabular-nums">
                          {hs.area_hectares.toFixed(2)} ha
                        </div>
                        <div className="text-[10.5px] tabular-nums text-[#9CA3AF]">
                          {hs.mean_valid_passes.toFixed(1)} clear passes
                        </div>
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-xs font-medium tabular-nums text-rose-300">
                        {formatSignedDeltaPercent(hs.mean_seasonal_delta)}
                      </div>
                      <div className="font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                        {hs.centroid_lat.toFixed(3)}, {hs.centroid_lon.toFixed(3)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* Compact Horizontal Map Dock Bar */}
      <div className="flex flex-nowrap items-center gap-2 rounded-xl border border-white/[0.09] bg-[#12151A]/92 px-2.5 py-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.45)] backdrop-blur-md sm:px-3">
        {/* Legend: Thematic dots in heatmap mode; 1-line satellite legend in swipe mode */}
        {viewMode === "swipe" ? (
          <>
            <div className="flex items-center gap-1.5 pr-1 text-[11px] font-medium text-[#D1D5DB]">
              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
              <span className="whitespace-nowrap sm:hidden">Dry ↔ Monsoon</span>
              <span className="hidden whitespace-nowrap sm:inline">
                {`Left: ${dryLegendLabel} · Right: ${monsoonLegendLabel}`}
              </span>
            </div>
            <span className="h-4 w-px shrink-0 bg-white/10" />
          </>
        ) : (
          <>
            <div className="hidden items-center gap-3 pr-1 text-[11px] font-medium text-[#9CA3AF] sm:flex">
              <span className="inline-flex items-center gap-1.5 text-[#F3F4F6]">
                <span className="h-2 w-2 rounded-full bg-amber-400" />
                <span>Moderate</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#F3F4F6]">
                <span className="h-2 w-2 rounded-full bg-rose-400" />
                <span>High Surge</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#F3F4F6]">
                <span className="h-2 w-2 rounded-full bg-blue-500" />
                <span>Permanent Water</span>
              </span>
            </div>
            <span className="hidden h-4 w-px bg-white/10 sm:inline-block" />
          </>
        )}

        {/* Layers Toggle Button */}
        <button
          type="button"
          aria-expanded={activePopover === "layers"}
          onClick={() =>
            setActivePopover((curr) => (curr === "layers" ? null : "layers"))
          }
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
            activePopover === "layers"
              ? "border-white/30 bg-[#252B36] text-[#F3F4F6]"
              : "border-white/[0.09] bg-[#1A1F27] text-[#F3F4F6] hover:border-white/20"
          }`}
        >
          <Layers className="h-3.5 w-3.5 text-[#9CA3AF]" />
          <span>Layers</span>
        </button>

        {/* 15 Flood Zones Toggle Button */}
        <button
          type="button"
          aria-expanded={activePopover === "hotspots"}
          onClick={() =>
            setActivePopover((curr) => (curr === "hotspots" ? null : "hotspots"))
          }
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium tabular-nums transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
            activePopover === "hotspots"
              ? "border-white/30 bg-[#252B36] text-[#F3F4F6]"
              : "border-white/[0.09] bg-[#1A1F27] text-[#F3F4F6] hover:border-white/20"
          }`}
        >
          <Flame className="h-3.5 w-3.5 text-amber-400" />
          <span>
            {hotspotCountLabel} Flood Zone{hotspotCountLabel === 1 ? "" : "s"}
          </span>
        </button>
      </div>
    </nav>
  );
}
