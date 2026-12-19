import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Flame,
  Layers,
  MapPin,
  SlidersHorizontal,
} from "lucide-react";
import type {
  CalibrationPreset,
  Hotspot,
  OverlayLayerKey,
  ViewMode,
} from "../types/atlas";
import { formatSignedDeltaPercent } from "../utils/format";

interface LeftSidebarProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  activeRunId: string | null;
  concurrency?: number;
  viewMode: ViewMode;
  layerVisibility: Record<OverlayLayerKey, boolean>;
  onToggleLayer: (key: OverlayLayerKey) => void;
  masterOpacity: number;
  onOpacityChange: (value: number) => void;
  presets: CalibrationPreset[];
  selectedPresetKey: string | null;
  onSelectPreset: (preset: CalibrationPreset) => void;
  hotspots: Hotspot[];
  selectedHotspotId: string | null;
  onSelectHotspot: (hotspot: Hotspot) => void;
}

const LAYER_ITEMS: Array<{
  key: OverlayLayerKey;
  label: string;
  hint: string;
  swatchClass: string;
}> = [
  {
    key: "seasonal_expansion",
    label: "Seasonal Expansion",
    hint: "Monsoon − Dry delta (> 0)",
    swatchClass:
      "bg-gradient-to-r from-cyan-400 via-amber-400 to-rose-500",
  },
  {
    key: "permanent_water",
    label: "Permanent Water",
    hint: "Dry frequency ≥ 50%",
    swatchClass: "bg-[#0047AB]",
  },
  {
    key: "insufficient_data",
    label: "Insufficient Passes",
    hint: "< 2 clear monsoon passes",
    swatchClass: "bg-slate-500",
  },
];

export function LeftSidebar({
  isOpen,
  onToggleOpen,
  activeRunId,
  concurrency = 50,
  viewMode,
  layerVisibility,
  onToggleLayer,
  masterOpacity,
  onOpacityChange,
  presets,
  selectedPresetKey,
  onSelectPreset,
  hotspots,
  selectedHotspotId,
  onSelectHotspot,
}: LeftSidebarProps) {
  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={onToggleOpen}
        aria-label="Open atlas control sidebar"
        className="fixed left-4 top-16 z-30 flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950/88 px-3 py-2 text-xs font-medium text-slate-200 shadow-xl backdrop-blur-md transition hover:border-cyan-400/50 hover:text-cyan-200"
      >
        <Layers className="h-3.5 w-3.5 text-cyan-400" />
        <span>Layers & Hotspots</span>
        <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
      </button>
    );
  }

  return (
    <aside
      aria-label="Atlas controls, calibration presets, and hotspots"
      className="fixed bottom-4 left-4 top-16 z-30 flex w-80 flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/88 shadow-[0_20px_50px_rgba(0,0,0,0.65)] backdrop-blur-xl"
    >
      {/* Compact Mission Header */}
      <div className="flex items-start justify-between border-b border-slate-800/80 px-3.5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-sm font-semibold tracking-tight text-slate-100">
              ZameenTime
            </h1>
            <span className="text-slate-600">·</span>
            <span className="truncate text-xs font-medium text-cyan-300">
              Water Atlas
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Bengaluru 2023–2026 · 20m Sentinel-2 L2A
          </p>
          <div className="mt-2 inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-300">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
            <span className="font-mono">{activeRunId ?? "Connecting…"}</span>
            <span className="text-emerald-500/60">·</span>
            <span>{concurrency}x AWS Distributed Map</span>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleOpen}
          aria-label="Collapse left sidebar"
          className="ml-2 rounded-md border border-slate-800 bg-slate-900/70 p-1 text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Rail Content */}
      <div className="zt-scroll flex-1 space-y-4 overflow-y-auto px-3.5 py-3">
        {/* Layer Controls + Master Opacity + Color Legend */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <Layers className="h-3.5 w-3.5 text-cyan-400" />
              <span>Atlas Layers</span>
            </div>
            {viewMode === "swipe" ? (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                RGB Swipe Active
              </span>
            ) : null}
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
                  className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left transition ${
                    viewMode === "swipe"
                      ? "cursor-not-allowed border-slate-800/50 bg-slate-900/30 opacity-50"
                      : checked
                        ? "border-slate-700/80 bg-slate-900/80 hover:border-cyan-500/40"
                        : "border-slate-800/60 bg-slate-950/50 hover:border-slate-700"
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-block h-2.5 w-6 shrink-0 rounded-sm ${item.swatchClass}`}
                      />
                      <span className="truncate text-xs font-medium text-slate-200">
                        {item.label}
                      </span>
                    </div>
                    <p className="mt-0.5 pl-8 text-[10px] text-slate-400">
                      {item.hint}
                    </p>
                  </div>
                  <span
                    className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
                      checked ? "bg-cyan-500/80" : "bg-slate-700"
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition ${
                        checked ? "translate-x-3.5" : "translate-x-0.5"
                      }`}
                    />
                  </span>
                </button>
              );
            })}
          </div>

          {/* Single Master Opacity Slider */}
          <div className="mt-2.5 rounded-lg border border-slate-800/70 bg-slate-900/50 px-2.5 py-2">
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1.5 font-medium text-slate-300">
                <SlidersHorizontal className="h-3 w-3 text-cyan-400" />
                Master Opacity
              </span>
              <span className="font-mono text-cyan-300">{masterOpacity}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={masterOpacity}
              disabled={viewMode === "swipe"}
              onChange={(e) => onOpacityChange(Number(e.target.value))}
              aria-label="Master overlay opacity"
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-800 accent-cyan-400 disabled:cursor-not-allowed disabled:opacity-45"
            />
            <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
              <span>Cyan → Amber → Crimson (Δ)</span>
              <span>Cobalt (Perm) · Slate (&lt;2)</span>
            </div>
          </div>
        </section>

        {/* Quick Calibration Jump Buttons */}
        <section>
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <Crosshair className="h-3.5 w-3.5 text-cyan-400" />
            <span>Calibration Landmarks</span>
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            {presets.map((preset) => {
              const active = selectedPresetKey === preset.key;
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => onSelectPreset(preset)}
                  className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition ${
                    active
                      ? "border-cyan-400/60 bg-cyan-500/12 text-cyan-100 shadow-[0_0_16px_rgba(34,211,238,0.12)]"
                      : "border-slate-800/80 bg-slate-900/55 text-slate-200 hover:border-slate-700 hover:bg-slate-900"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <MapPin
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active ? "text-cyan-300" : "text-slate-400"
                      }`}
                    />
                    <div>
                      <div className="text-xs font-medium leading-tight">
                        {preset.label}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {preset.subtitle}
                      </div>
                    </div>
                  </div>
                  <span className="font-mono text-[10px] text-slate-500">
                    {preset.lat.toFixed(3)}, {preset.lon.toFixed(3)}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Top 15 Discovered Hotspots */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <Flame className="h-3.5 w-3.5 text-amber-400" />
              <span>Top {hotspots.length || 15} Seasonal Hotspots</span>
            </div>
            <span className="font-mono text-[10px] text-slate-500">
              Area · Δ%
            </span>
          </div>

          {hotspots.length === 0 ? (
            <div className="rounded-lg border border-slate-800/70 bg-slate-900/40 px-3 py-4 text-center text-xs text-slate-400">
              Loading discovered seasonal hotspots…
            </div>
          ) : (
            <div className="space-y-1.5">
              {hotspots.map((hs, idx) => {
                const rank = `#${String(idx + 1).padStart(2, "0")}`;
                const active = selectedHotspotId === hs.id;
                return (
                  <button
                    key={hs.id}
                    type="button"
                    onClick={() => onSelectHotspot(hs)}
                    className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left transition ${
                      active
                        ? "border-amber-400/60 bg-amber-500/12 text-amber-100"
                        : "border-slate-800/80 bg-slate-900/50 text-slate-200 hover:border-amber-500/35 hover:bg-slate-900/90"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          active
                            ? "bg-amber-400 text-slate-950"
                            : "bg-slate-800 text-amber-300"
                        }`}
                      >
                        {rank}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-medium">
                          {hs.area_hectares.toFixed(2)} ha
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {hs.mean_valid_passes.toFixed(1)} valid passes
                        </div>
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-xs font-semibold text-rose-300">
                        {formatSignedDeltaPercent(hs.mean_seasonal_delta)}
                      </div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {hs.centroid_lat.toFixed(3)}, {hs.centroid_lon.toFixed(3)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
