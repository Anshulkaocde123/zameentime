import type {
  CalibrationPointInput,
  CalibrationPreset,
  ConfidenceTier,
  RiskClass,
  SceneMetadata,
} from "../types/atlas";

export const DEFAULT_CALIBRATION_PRESETS: CalibrationPreset[] = [
  {
    key: "ulsoor_lake",
    label: "Ulsoor Lake",
    subtitle: "Permanent Control",
    lat: 12.9818,
    lon: 77.6203,
  },
  {
    key: "bellandur_lake",
    label: "Bellandur Lake",
    subtitle: "Seasonal Expansion",
    lat: 12.9369,
    lon: 77.6685,
  },
  {
    key: "varthur_lake",
    label: "Varthur Lake",
    subtitle: "Hyacinth / Fringe",
    lat: 12.9482,
    lon: 77.7418,
  },
  {
    key: "ecospace_orr",
    label: "Ecospace ORR",
    subtitle: "Urban Corridor",
    lat: 12.9279,
    lon: 77.681,
  },
  {
    key: "indiranagar_control",
    label: "Indiranagar",
    subtitle: "Dry Control",
    lat: 12.9784,
    lon: 77.6408,
  },
];

export interface RiskBadgeMeta {
  label: string;
  shortLabel: string;
  badgeClass: string;
  dotClass: string;
}

const RISK_META: Record<RiskClass, RiskBadgeMeta> = {
  PERMANENT_WATER: {
    label: "Permanent Water Body",
    shortLabel: "Permanent Water Body",
    badgeClass:
      "bg-blue-500/15 text-blue-300 border border-blue-400/40 shadow-[0_0_12px_rgba(59,130,246,0.18)]",
    dotClass: "bg-blue-400",
  },
  HIGH_SEASONAL_EXPANSION: {
    label: "High Monsoon Surge",
    shortLabel: "High Monsoon Surge",
    badgeClass:
      "bg-rose-500/15 text-rose-300 border border-rose-400/45 shadow-[0_0_12px_rgba(244,63,94,0.2)]",
    dotClass: "bg-rose-400",
  },
  MODERATE_SEASONAL_WATER: {
    label: "Moderate Seasonal Water",
    shortLabel: "Moderate Seasonal Water",
    badgeClass:
      "bg-amber-500/15 text-amber-300 border border-amber-400/40 shadow-[0_0_12px_rgba(245,158,11,0.16)]",
    dotClass: "bg-amber-400",
  },
  LOW_SIGNAL_DRY: {
    label: "Usually Dry",
    shortLabel: "Usually Dry",
    badgeClass: "bg-slate-700/45 text-slate-200 border border-slate-600/60",
    dotClass: "bg-slate-400",
  },
  INSUFFICIENT_DATA: {
    label: "Cloud-Obscured / Low Data",
    shortLabel: "Cloud-Obscured / Low Data",
    badgeClass: "bg-zinc-800/70 text-zinc-300 border border-zinc-600/60",
    dotClass: "bg-zinc-400",
  },
};

export interface ConfidenceBadgeMeta {
  label: string;
  badgeClass: string;
}

const CONFIDENCE_META: Record<ConfidenceTier, ConfidenceBadgeMeta> = {
  HIGH: {
    label: "HIGH CONFIDENCE",
    badgeClass: "bg-emerald-500/15 text-emerald-300 border border-emerald-500/40",
  },
  MODERATE: {
    label: "MODERATE CONFIDENCE",
    badgeClass: "bg-cyan-500/15 text-cyan-300 border border-cyan-500/40",
  },
  LOW: {
    label: "LOW CONFIDENCE",
    badgeClass: "bg-amber-500/15 text-amber-300 border border-amber-500/40",
  },
  INSUFFICIENT_DATA: {
    label: "INSUFFICIENT PASSES",
    badgeClass: "bg-zinc-700/40 text-zinc-300 border border-zinc-600/60",
  },
};

export function getRiskBadgeMeta(riskClass: RiskClass): RiskBadgeMeta {
  return RISK_META[riskClass] ?? RISK_META.INSUFFICIENT_DATA;
}

export function getConfidenceBadgeMeta(tier: ConfidenceTier): ConfidenceBadgeMeta {
  return CONFIDENCE_META[tier] ?? CONFIDENCE_META.INSUFFICIENT_DATA;
}

export function formatPercent(fraction: number, decimals = 1): string {
  const safe = Number.isFinite(fraction) ? fraction : 0;
  return `${(safe * 100).toFixed(decimals)}%`;
}

export function formatSignedDeltaPercent(delta: number, decimals = 1): string {
  const safe = Number.isFinite(delta) ? delta : 0;
  const pct = safe * 100;
  const prefix = pct > 0 ? "+" : "";
  return `${prefix}${pct.toFixed(decimals)}%`;
}

export function formatWilsonRange(ci: [number, number], decimals = 1): string {
  const lo = Number.isFinite(ci[0]) ? ci[0] : 0;
  const hi = Number.isFinite(ci[1]) ? ci[1] : 0;
  return `${(lo * 100).toFixed(decimals)}–${(hi * 100).toFixed(decimals)}%`;
}

export function resolveCalibrationCoords(
  entry: CalibrationPointInput | undefined,
  fallbackLat: number,
  fallbackLon: number,
): { lat: number; lon: number } {
  if (Array.isArray(entry)) {
    if (entry.length >= 2) {
      const [lat, lon] = entry;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        return { lat, lon };
      }
    }
  } else if (entry && typeof entry === "object") {
    const lat = Number(entry.lat);
    const lon = Number(entry.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      return { lat, lon };
    }
  }
  return { lat: fallbackLat, lon: fallbackLon };
}

export function buildCalibrationPresets(
  calibrationPoints?: Record<string, CalibrationPointInput>,
): CalibrationPreset[] {
  return DEFAULT_CALIBRATION_PRESETS.map((preset) => {
    const coords = resolveCalibrationCoords(
      calibrationPoints?.[preset.key],
      preset.lat,
      preset.lon,
    );
    return {
      ...preset,
      lat: coords.lat,
      lon: coords.lon,
    };
  });
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function formatSceneBadgeLabel(
  scene: SceneMetadata | null | undefined,
  fallback: string,
): string {
  if (!scene) return fallback;
  const seasonLabel = scene.season.toLowerCase() === "dry" ? "Dry" : "Monsoon";
  const match = /_(\d{4})(\d{2})(\d{2})T/.exec(scene.scene_id || "");
  if (match) {
    const year = match[1];
    const monthIdx = Number.parseInt(match[2], 10) - 1;
    const month = MONTH_ABBR[monthIdx];
    if (month) {
      return `${seasonLabel} · ${month} ${year}`;
    }
  }
  return `${seasonLabel} · ${scene.year}`;
}

export function formatCalibrationName(key: string): string {
  const preset = DEFAULT_CALIBRATION_PRESETS.find((p) => p.key === key);
  if (preset) return preset.label;
  return key
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
