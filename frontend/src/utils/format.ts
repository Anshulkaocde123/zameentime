import type {
  CalibrationPointInput,
  CalibrationPreset,
  ConfidenceTier,
  ExplainResponse,
  PersonaMode,
  QueryResponse,
  RiskClass,
  SceneMetadata,
  ViewMode,
  WinterDecisionVerdict,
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

export interface LocationLandmark {
  name?: string;
  label?: string;
  lat: number;
  lon: number;
}

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusKm * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Resolves a human-readable plot title from nearby Bengaluru landmarks/localities
 * within `maxDistanceKm`, falling back to "Selected Bengaluru Plot".
 */
export function resolvePlotLocationTitle(
  lat: number,
  lon: number,
  landmarks: ReadonlyArray<LocationLandmark> = DEFAULT_CALIBRATION_PRESETS,
  maxDistanceKm = 1.2,
): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return "Selected Bengaluru Plot";
  }

  let bestName: string | null = null;
  let bestDist = Infinity;

  for (const item of landmarks) {
    const candidateName = (item.name ?? item.label ?? "").trim();
    if (!candidateName) continue;
    const dist = haversineDistanceKm(lat, lon, item.lat, item.lon);
    if (dist <= maxDistanceKm && dist < bestDist) {
      bestDist = dist;
      bestName = candidateName;
    }
  }

  return bestName ?? "Selected Bengaluru Plot";
}

export type OpticalHyacinthCheckInput = Pick<
  QueryResponse,
  "monsoon_valid_count" | "yearly_monsoon"
>;

/**
 * Returns true when a high-visibility site (>=10 monsoon passes) shows at least
 * one 0% open-water year (with >=2 valid passes) alongside a >=30% water year—
 * indicating seasonal vegetation/hyacinth or lake foam can mask open water.
 */
export function shouldShowOpticalHyacinthNote(
  input: OpticalHyacinthCheckInput | null | undefined,
): boolean {
  if (!input || !Number.isFinite(input.monsoon_valid_count) || input.monsoon_valid_count < 10) {
    return false;
  }
  if (!input.yearly_monsoon) {
    return false;
  }

  let hasZeroYear = false;
  let hasHighWaterYear = false;

  for (const point of Object.values(input.yearly_monsoon)) {
    if (!point || !Number.isFinite(point.valid) || !Number.isFinite(point.freq)) {
      continue;
    }
    if (point.valid >= 2 && point.freq === 0) {
      hasZeroYear = true;
    }
    if (point.valid > 0 && point.freq >= 0.3) {
      hasHighWaterYear = true;
    }
  }

  return hasZeroYear && hasHighWaterYear;
}

export function formatBriefLatencyLabel(totalMs: number, cacheHit: boolean): string {
  const safeMs = Number.isFinite(totalMs) && totalMs >= 0 ? totalMs : 0;
  const duration =
    safeMs >= 1000
      ? `${(safeMs / 1000).toFixed(1)}s`
      : `${Math.round(safeMs)}ms`;
  return `${cacheHit ? "Cached" : "Live"} · ${duration}`;
}

const BRIEF_ENUM_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /:\s*Permanent water\s*,?\s*\bFLAT_PERMANENT\b(?:\s+trend)?/gi,
    ": Permanent Water Basin (2023–2026)",
  ],
  [/,\s*\bFLAT_PERMANENT\b(?:\s+trend)?/g, " (2023–2026 permanent water)"],
  [/\bFLAT_PERMANENT\b(?:\s+trend)?/g, "stable permanent water (2023–2026)"],
  [/,\s*\bSTABLE_DRY\b(?:\s+trend)?/g, " (2023–2026 dry baseline)"],
  [/\bSTABLE_DRY\b(?:\s+trend)?/g, "consistently dry baseline"],
  [
    /,\s*\bOPTICAL_MASKED_VARIABLE\b(?:\s+trend)?/g,
    " (intermittent open-water visibility)",
  ],
  [
    /\bOPTICAL_MASKED_VARIABLE\b(?:\s+trend)?/g,
    "intermittent open-water visibility",
  ],
  [/,\s*\bISOLATED_SPIKE_DRY\b(?:\s+trend)?/g, " (isolated single-year spike)"],
  [/\bISOLATED_SPIKE_DRY\b(?:\s+trend)?/g, "isolated single-year spike"],
  [/,\s*\bUPWARD_SURGE\b(?:\s+trend)?/g, " (rising recent monsoon signal)"],
  [/\bUPWARD_SURGE\b(?:\s+trend)?/g, "rising recent monsoon signal"],
  [/,\s*\bDOWNWARD_SHIFT\b(?:\s+trend)?/g, " (declining recent monsoon signal)"],
  [/\bDOWNWARD_SHIFT\b(?:\s+trend)?/g, "declining recent monsoon signal"],
  [/,\s*\bSEASONAL_FLUCTUATION\b(?:\s+trend)?/g, " (seasonal variation)"],
  [/\bSEASONAL_FLUCTUATION\b(?:\s+trend)?/g, "seasonal variation"],
  [
    /,\s*\bINSUFFICIENT_DATA\b(?:\s+trend)?/g,
    " (limited clear satellite passes)",
  ],
  [/\bINSUFFICIENT_DATA\b(?:\s+trend)?/g, "limited clear satellite passes"],
  [/\bHIGH_SEASONAL_EXPANSION\b/g, "high seasonal flood expansion"],
  [/\bMODERATE_SEASONAL_WATER\b/g, "moderate seasonal pooling"],
  [/\bPERMANENT_WATER\b/g, "permanent water body"],
  [/\bLOW_SIGNAL_DRY\b/g, "consistently dry ground"],
];

/**
 * Display-only sanitizer stripping leaked uppercase backend enum tokens into
 * natural phrasing while preserving all numeric counts, percentages, and CIs.
 */
export function cleanBriefText(text: string): string {
  if (!text) return "";
  let cleaned = text;
  for (const [pattern, replacement] of BRIEF_ENUM_REPLACEMENTS) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  cleaned = cleaned.replace(
    /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g,
    (token) => token.toLowerCase().replaceAll("_", " "),
  );
  return cleaned
    .replace(/\s+,/g, ",")
    .replace(/,\s*\(/g, " (")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export type WinterVerdictInput = Pick<
  QueryResponse,
  | "risk_class"
  | "monsoon_freq"
  | "dry_freq"
  | "seasonal_delta"
  | "monsoon_water_count"
  | "monsoon_valid_count"
>;

export function getWinterDecisionVerdict(
  input: WinterVerdictInput,
  persona: PersonaMode,
): WinterDecisionVerdict {
  const dryPct = formatPercent(input.dry_freq, 0);
  const monsoonPct = formatPercent(input.monsoon_freq, 0);
  const signedDelta = formatSignedDeltaPercent(input.seasonal_delta, 0);
  const water = Math.max(0, Math.round(input.monsoon_water_count));
  const valid = Math.max(0, Math.round(input.monsoon_valid_count));
  const dryAdj = input.dry_freq <= 0.05 ? "dry" : "mostly dry";

  switch (input.risk_class) {
    case "HIGH_SEASONAL_EXPANSION":
      return {
        riskClass: "HIGH_SEASONAL_EXPANSION",
        tone: "red",
        badgeLabel: "Hidden Monsoon Flood Risk",
        headlineCopy:
          persona === "homebuyer"
            ? `Even though this spot looks ${dryAdj} in December (${dryPct}), satellites caught standing water in ${water} of ${valid} monsoon passes (${signedDelta} surge). Inspect basement drainage, plinth height, and backup sump pumps before renting or buying.`
            : `December offers a clear dry-weather window (${dryPct}) at a plot that sees a ${signedDelta} monsoon surge (${water} of ${valid} passes). Prioritize storm-drain desilting, culvert clearance, and encroachment checks here before June rains.`,
        cardClass:
          "border border-white/10 border-l-[3px] border-l-red-500 bg-[#1A1F27]",
        badgeClass: "border-red-500/40 bg-red-500/15 text-red-200",
        dotClass: "bg-red-500",
      };

    case "PERMANENT_WATER":
      return {
        riskClass: "PERMANENT_WATER",
        tone: "blue-amber",
        badgeLabel: "Permanent Lake / Buffer Zone",
        headlineCopy:
          persona === "homebuyer"
            ? `Satellites confirm persistent surface water here in both dry winter (${dryPct}) and monsoon (${monsoonPct}) months. Avoid ground-level construction and verify NGT and BBMP lake buffer-zone rules before any transaction.`
            : `Permanent open water is present across dry (${dryPct}) and monsoon (${monsoonPct}) passes (${valid} monsoon observations). Use December's lower levels to inspect lake bunds, inlet siltation, and water-hyacinth cover.`,
        cardClass:
          "border border-white/10 border-l-[3px] border-l-blue-500 bg-[#1A1F27]",
        badgeClass: "border-blue-500/40 bg-blue-500/15 text-blue-200",
        dotClass: "bg-blue-500",
      };

    case "MODERATE_SEASONAL_WATER":
      return {
        riskClass: "MODERATE_SEASONAL_WATER",
        tone: "amber",
        badgeLabel: "Moderate Monsoon Pooling",
        headlineCopy:
          persona === "homebuyer"
            ? `This ground stays mostly dry in December (${dryPct}), but satellites recorded intermittent monsoon pooling (${monsoonPct} across ${water} of ${valid} passes). Check street slope, compound drainage, and parking elevation before moving in.`
            : `This site shows moderate seasonal pooling (${signedDelta} increase from dry winter to ${monsoonPct} in monsoon). Schedule preventive storm-drain cleaning and local road-grade checks before the monsoon arrives.`,
        cardClass:
          "border border-white/10 border-l-[3px] border-l-amber-500 bg-[#1A1F27]",
        badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-200",
        dotClass: "bg-amber-500",
      };

    case "LOW_SIGNAL_DRY":
      return {
        riskClass: "LOW_SIGNAL_DRY",
        tone: "green",
        badgeLabel: "Consistently Dry Ground",
        headlineCopy:
          persona === "homebuyer"
            ? `Across four years of satellite passes, this plot stays consistently dry in both December (${dryPct}) and the monsoon (${monsoonPct}). No surface waterlogging signal appeared here, though normal building drainage checks still apply.`
            : `Ground remains reliably dry across seasons (${dryPct} dry, ${monsoonPct} monsoon across ${valid} monsoon passes). No priority winter flood-mitigation or desilting work is indicated for this parcel.`,
        cardClass:
          "border border-white/10 border-l-[3px] border-l-emerald-500 bg-[#1A1F27]",
        badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
        dotClass: "bg-emerald-500",
      };

    case "INSUFFICIENT_DATA":
    default:
      return {
        riskClass: "INSUFFICIENT_DATA",
        tone: "slate",
        badgeLabel: "Cloud-Obscured Satellite View",
        headlineCopy:
          persona === "homebuyer"
            ? `Too few cloud-free satellite passes (${valid} monsoon passes) exist to score this exact 20m spot in December. Open the satellite evidence below for the surrounding 60m signal or check street drainage in person.`
            : `Cloud cover or surface obstruction left only ${valid} valid monsoon passes at this 20m grid cell. Review the surrounding 60m neighborhood trend below or schedule a quick field inspection.`,
        cardClass:
          "border border-white/10 border-l-[3px] border-l-slate-500 bg-[#1A1F27]",
        badgeClass: "border-slate-500/40 bg-slate-500/15 text-slate-300",
        dotClass: "bg-slate-400",
      };
  }
}

export function buildPlotPermalink(
  lat: number,
  lon: number,
  mode: ViewMode,
  origin?: string,
  pathname?: string,
): string {
  const baseOrigin =
    origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  const basePath =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
  const qs = new URLSearchParams({
    lat: lat.toFixed(6),
    lon: lon.toFixed(6),
    mode,
  });
  return `${baseOrigin}${basePath}?${qs.toString()}`;
}

export interface ParsedInitialUrlState {
  lat: number | null;
  lon: number | null;
  mode: ViewMode;
}

export function parseInitialUrlState(search: string): ParsedInitialUrlState {
  const params = new URLSearchParams(search);
  const rawMode = params.get("mode");
  const mode: ViewMode = rawMode === "swipe" ? "swipe" : "heatmap";

  const rawLat = params.get("lat")?.trim() ?? "";
  const rawLon = params.get("lon")?.trim() ?? "";
  if (!rawLat || !rawLon) {
    return { lat: null, lon: null, mode };
  }

  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return { lat: null, lon: null, mode };
  }

  return { lat, lon, mode };
}

export interface BuildWinterBriefParams {
  queryResult: QueryResponse;
  persona: PersonaMode;
  verdict: WinterDecisionVerdict;
  brief?: ExplainResponse | null;
  permalink?: string;
  generatedAtIso?: string;
  locationTitle?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildPrintableWinterReportHtml({
  queryResult,
  persona,
  verdict,
  brief,
  permalink,
  generatedAtIso,
  locationTitle = "Selected Bengaluru Plot",
}: BuildWinterBriefParams): string {
  const timestamp = generatedAtIso ?? new Date().toISOString();
  const personaLabel =
    persona === "homebuyer" ? "Renting / Buying" : "City Planner";
  const years = ["2023", "2024", "2025", "2026"] as const;
  const showOpticalNote = shouldShowOpticalHyacinthNote(queryResult);

  const toneAccent =
    verdict.tone === "red"
      ? "#dc2626"
      : verdict.tone === "amber"
        ? "#d97706"
        : verdict.tone === "blue-amber"
          ? "#2563eb"
          : verdict.tone === "green"
            ? "#059669"
            : "#475569";

  const yearlyRows = years
    .map((yr) => {
      const pt = queryResult.yearly_monsoon[yr] ?? {
        water: 0,
        valid: 0,
        freq: 0,
      };
      const freqLabel = pt.valid > 0 ? formatPercent(pt.freq) : "N/A";
      return `<tr><td>${yr}</td><td>${escapeHtml(freqLabel)}</td><td>${pt.water}/${pt.valid} passes</td></tr>`;
    })
    .join("");

  const hotspotHtml = queryResult.nearest_hotspot
    ? `<p><strong>${escapeHtml(queryResult.nearest_hotspot.id)}</strong> · ${queryResult.nearest_hotspot.distance_km.toFixed(2)} km away · ${queryResult.nearest_hotspot.area_hectares.toFixed(2)} ha · ${escapeHtml(formatSignedDeltaPercent(queryResult.nearest_hotspot.mean_seasonal_delta))} surge</p>`
    : "<p>No seasonal flood hotspot recorded nearby.</p>";

  const opticalHtml = showOpticalNote
    ? `<div class="note"><strong>Optical Note:</strong> Sentinel-2 tracks open surface water. Dense water hyacinth or lake foam can temporarily mask open water in some years.</div>`
    : "";

  const aiBriefHtml = brief
    ? `
      <section>
        <h2>5. AI Hydrologist Brief (${escapeHtml(brief.lang.toUpperCase())})</h2>
        <p class="sub">${escapeHtml(brief.voice.id)} · ${escapeHtml(brief.telemetry.model_id)}</p>
        <h3>${escapeHtml(cleanBriefText(brief.brief.headline))}</h3>
        <p>${escapeHtml(cleanBriefText(brief.brief.summary))}</p>
        <ul>${brief.brief.key_drivers.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>
        <p class="rec"><strong>Recommendation:</strong> ${escapeHtml(brief.brief.recommendation)}</p>
      </section>`
    : "";

  const permalinkHtml = permalink
    ? `<div><strong>Permalink:</strong> <span>${escapeHtml(permalink)}</span></div>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>ZameenTime Winter Inspection Report — ${escapeHtml(locationTitle)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; color: #111827; margin: 28px; line-height: 1.5; font-size: 13px; }
    header { border-bottom: 2px solid #111827; padding-bottom: 12px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
    h1 { margin: 0; font-size: 20px; letter-spacing: -0.02em; }
    .meta { color: #4b5563; font-size: 11px; font-family: ui-monospace, monospace; text-align: right; }
    .verdict { border: 1px solid #d1d5db; border-left: 5px solid ${toneAccent}; background: #f9fafb; padding: 12px 14px; border-radius: 6px; margin-bottom: 16px; }
    .verdict-title { font-weight: 700; font-size: 15px; color: ${toneAccent}; margin-bottom: 4px; }
    h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; margin: 18px 0 8px; }
    h3 { font-size: 14px; margin: 6px 0; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .card { border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px 12px; background: #fff; }
    .metric { font-size: 20px; font-weight: 700; font-family: ui-monospace, monospace; margin: 2px 0; }
    .sub { color: #6b7280; font-size: 11px; margin: 0; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; font-family: ui-monospace, monospace; font-size: 12px; }
    th, td { border: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; }
    th { background: #f3f4f6; font-weight: 600; }
    .note, .rec { background: #f3f4f6; border-left: 3px solid #6b7280; padding: 8px 10px; margin-top: 10px; border-radius: 4px; }
    footer { margin-top: 20px; padding-top: 10px; border-top: 1px solid #e5e7eb; font-size: 11px; font-family: ui-monospace, monospace; color: #4b5563; }
    @media print { body { margin: 14mm; } }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>ZameenTime: Water Atlas — Winter Inspection Report</h1>
      <div class="sub">${escapeHtml(locationTitle)} · ${queryResult.pixel_lat.toFixed(5)}°N, ${queryResult.pixel_lon.toFixed(5)}°E · Persona: ${escapeHtml(personaLabel)}</div>
    </div>
    <div class="meta">
      <div>Run ID: ${escapeHtml(queryResult.telemetry.active_run_id)}</div>
      <div>Generated: ${escapeHtml(timestamp)}</div>
    </div>
  </header>
  <section class="verdict">
    <div class="verdict-title">${escapeHtml(verdict.badgeLabel)} (${escapeHtml(queryResult.risk_class)} · ${escapeHtml(queryResult.confidence_tier)})</div>
    <div>${escapeHtml(verdict.headlineCopy)}</div>
  </section>
  <section>
    <h2>1. Dry Winter vs. Monsoon Presence (95% Wilson CI)</h2>
    <div class="grid">
      <div class="card">
        <div class="sub">Dry Winter Baseline (Feb–Apr)</div>
        <div class="metric">${escapeHtml(formatPercent(queryResult.dry_freq))}</div>
        <div class="sub">${queryResult.dry_water_count}/${queryResult.dry_valid_count} passes · 95% CI: ${escapeHtml(formatWilsonRange(queryResult.dry_wilson_ci))}</div>
      </div>
      <div class="card">
        <div class="sub">Monsoon Water Frequency (Jun–Nov)</div>
        <div class="metric">${escapeHtml(formatPercent(queryResult.monsoon_freq))}</div>
        <div class="sub">${queryResult.monsoon_water_count}/${queryResult.monsoon_valid_count} passes · 95% CI: ${escapeHtml(formatWilsonRange(queryResult.monsoon_wilson_ci))} · Delta ${escapeHtml(formatSignedDeltaPercent(queryResult.seasonal_delta))}</div>
      </div>
    </div>
    <p class="sub" style="margin-top:8px;">Surrounding 60m (3×3 mean): ${escapeHtml(formatPercent(queryResult.neighborhood_60m_mean_monsoon_freq))} · 20m Grid Cell: Row ${queryResult.telemetry.pixel_row}, Col ${queryResult.telemetry.pixel_col} (EPSG:32643)</p>
  </section>
  <section>
    <h2>2. 2023–2026 Yearly Monsoon Breakdown</h2>
    <table>
      <thead><tr><th>Year</th><th>Monsoon Water %</th><th>Clear Passes</th></tr></thead>
      <tbody>${yearlyRows}</tbody>
    </table>
    ${opticalHtml}
  </section>
  <section>
    <h2>3. Nearest Discovered Seasonal Flood Zone</h2>
    ${hotspotHtml}
  </section>
  ${aiBriefHtml}
  <footer>
    <div><strong>Active Run ID:</strong> ${escapeHtml(queryResult.telemetry.active_run_id)} · <strong>Source:</strong> Sentinel-2 Collection 1 L2A (Earth Search v1)</div>
    ${permalinkHtml}
  </footer>
</body>
</html>`;
}

export function buildWinterBriefText({
  queryResult,
  persona,
  verdict,
  brief,
  permalink,
  generatedAtIso,
}: BuildWinterBriefParams): string {
  const timestamp = generatedAtIso ?? new Date().toISOString();
  const personaLabel =
    persona === "homebuyer" ? "Renting / Buying" : "City Planner";
  const years = ["2023", "2024", "2025", "2026"] as const;

  const lines: string[] = [
    "ZAMEENTIME: WATER ATLAS — WINTER INSPECTION MEMO",
    "================================================================",
    `Generated At (UTC) : ${timestamp}`,
    `Audience Persona   : ${personaLabel}`,
    `Queried WGS84      : ${queryResult.lat.toFixed(6)}, ${queryResult.lon.toFixed(6)}`,
    `Snapped 20m Cell   : ${queryResult.pixel_lat.toFixed(6)}, ${queryResult.pixel_lon.toFixed(6)} (Row ${queryResult.telemetry.pixel_row}, Col ${queryResult.telemetry.pixel_col} · EPSG:32643)`,
    "",
    "1. WINTER DECISION VERDICT",
    "----------------------------------------------------------------",
    `Verdict            : ${verdict.badgeLabel}`,
    `Risk Class         : ${queryResult.risk_class}`,
    `Confidence Tier    : ${queryResult.confidence_tier}`,
    `Assessment         : ${verdict.headlineCopy}`,
    "",
    "2. 4-YEAR SENTINEL-2 PASS COUNTS & 95% WILSON CONFIDENCE INTERVALS",
    "----------------------------------------------------------------",
    `Monsoon Presence   : ${formatPercent(queryResult.monsoon_freq)} (${queryResult.monsoon_water_count}/${queryResult.monsoon_valid_count} passes) | 95% Wilson CI: ${formatWilsonRange(queryResult.monsoon_wilson_ci)}`,
    `Dry-Season Base    : ${formatPercent(queryResult.dry_freq)} (${queryResult.dry_water_count}/${queryResult.dry_valid_count} passes) | 95% Wilson CI: ${formatWilsonRange(queryResult.dry_wilson_ci)}`,
    `Seasonal Surge     : ${formatSignedDeltaPercent(queryResult.seasonal_delta)} (Monsoon - Dry)`,
    `60m Neighborhood   : ${formatPercent(queryResult.neighborhood_60m_mean_monsoon_freq)} (3x3 window mean)`,
    "",
    "3. 2023-2026 YEARLY MONSOON BREAKDOWN",
    "----------------------------------------------------------------",
  ];

  for (const yr of years) {
    const pt = queryResult.yearly_monsoon[yr] ?? { water: 0, valid: 0, freq: 0 };
    const freqLabel = pt.valid > 0 ? formatPercent(pt.freq) : "N/A";
    lines.push(`  - ${yr}: ${freqLabel} (${pt.water}/${pt.valid} passes)`);
  }

  lines.push("");
  lines.push("4. NEAREST DISCOVERED SEASONAL HOTSPOT");
  lines.push("----------------------------------------------------------------");
  if (queryResult.nearest_hotspot) {
    const hs = queryResult.nearest_hotspot;
    lines.push(
      `${hs.id} · ${hs.distance_km.toFixed(2)} km away · ${hs.area_hectares.toFixed(2)} ha · ${formatSignedDeltaPercent(hs.mean_seasonal_delta)} mean surge (Centroid ${hs.centroid_lat.toFixed(5)}, ${hs.centroid_lon.toFixed(5)})`,
    );
  } else {
    lines.push("None reported for this query.");
  }

  lines.push("");
  lines.push("5. AI HYDROLOGIST SUMMARY");
  lines.push("----------------------------------------------------------------");
  if (brief) {
    lines.push(`Language           : ${brief.lang.toUpperCase()} (${brief.voice.id} / ${brief.telemetry.model_id})`);
    lines.push(`Headline           : ${cleanBriefText(brief.brief.headline)}`);
    lines.push(`Summary            : ${cleanBriefText(brief.brief.summary)}`);
    if (brief.brief.key_drivers.length > 0) {
      lines.push("Key Drivers        :");
      for (const driver of brief.brief.key_drivers) {
        lines.push(`  * ${driver}`);
      }
    }
    lines.push(`Recommendation     : ${brief.brief.recommendation}`);
  } else {
    lines.push(
      'Not generated in this session (click "Listen to AI Brief" in the inspector to synthesize).',
    );
  }

  lines.push("");
  lines.push("6. MVCC & DATA PROVENANCE");
  lines.push("----------------------------------------------------------------");
  lines.push(`Active Run ID      : ${queryResult.telemetry.active_run_id}`);
  lines.push(
    "Satellite Archive  : Sentinel-2 Collection 1 L2A (sentinel-2-c1-l2a) via Earth Search v1",
  );
  lines.push(
    `Serve Telemetry    : COG /vsis3/ ${queryResult.telemetry.cog_read_ms.toFixed(2)} ms · Total ${queryResult.telemetry.total_ms.toFixed(2)} ms · MVCC Cache ${queryResult.telemetry.mvcc_cache_hit ? "HIT" : "MISS"}`,
  );
  if (permalink) {
    lines.push(`Permalink          : ${permalink}`);
  }

  return `${lines.join("\n")}\n`;
}
