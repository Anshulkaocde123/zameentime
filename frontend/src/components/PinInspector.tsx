import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Flame,
  Link2,
  Loader2,
  Printer,
  SplitSquareHorizontal,
  TrendingUp,
  Volume2,
  X,
} from "lucide-react";
import { explainPixel } from "../api/client";
import type {
  ExplainLanguage,
  ExplainResponse,
  PersonaMode,
  QueryResponse,
  ViewMode,
  YearlyMonsoonPoint,
} from "../types/atlas";
import {
  buildPlotPermalink,
  buildPrintableWinterReportHtml,
  buildWinterBriefText,
  cleanBriefText,
  formatBriefLatencyLabel,
  formatPercent,
  formatSignedDeltaPercent,
  formatWilsonRange,
  getConfidenceBadgeMeta,
  getWinterDecisionVerdict,
  resolvePlotLocationTitle,
  shouldShowOpticalHyacinthNote,
} from "../utils/format";
import {
  ACTIVE_PILL_STYLE,
  GLASS_POPOVER_SURFACE,
  INACTIVE_PILL_STYLE,
  INACTIVE_SEGMENT_STYLE,
  INNER_CARD_SURFACE,
  SUBTLE_INNER_SURFACE,
  TACTILE_BTN,
} from "../utils/uiStyles";
import { BENGALURU_LOCALITIES } from "./LocalitySearch";

interface PinInspectorProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  queryResult: QueryResponse | null;
  isLoading: boolean;
  viewMode?: ViewMode;
  onFlyToNearestHotspot: (lat: number, lon: number, id: string) => void;
  onCompareSatellite?: (lat: number, lon: number) => void;
}

const TRAJECTORY_YEARS = ["2023", "2024", "2025", "2026"] as const;

const WILSON_CI_TOOLTIP =
  "95% Wilson confidence interval across clear Sentinel-2 passes";

function formatCompactLatLon(lat: number, lon: number): string {
  const latHem = lat >= 0 ? "N" : "S";
  const lonHem = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(4)}°${latHem}, ${Math.abs(lon).toFixed(4)}°${lonHem}`;
}

function WilsonConfidenceRow({
  label,
  barColorClass,
  freq,
  waterCount,
  validCount,
  wilsonCi,
}: {
  label: string;
  barColorClass: string;
  freq: number;
  waterCount: number;
  validCount: number;
  wilsonCi: [number, number];
}) {
  const loPct = Math.max(0, Math.min(100, wilsonCi[0] * 100));
  const hiPct = Math.max(loPct, Math.min(100, wilsonCi[1] * 100));
  const pointPct = Math.max(0, Math.min(100, freq * 100));

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <div className="flex items-baseline gap-1.5">
          <span className="font-medium text-[#F3F4F6]">{label}</span>
          <span className="font-mono tabular-nums text-[#D1D5DB]">
            {formatPercent(freq)}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-[#9CA3AF]">
            ({waterCount}/{validCount} passes)
          </span>
        </div>
        <span
          className="cursor-help font-mono text-[10.5px] tabular-nums text-[#9CA3AF] underline decoration-white/25 decoration-dotted underline-offset-2"
          title={WILSON_CI_TOOLTIP}
        >
          {formatWilsonRange(wilsonCi)}
        </span>
      </div>

      {/* Visual 95% Wilson CI Whisker Track */}
      <div
        className="relative h-1.5 w-full rounded-full bg-white/[0.08]"
        title={WILSON_CI_TOOLTIP}
      >
        <div
          className={`absolute top-1/2 h-1 -translate-y-1/2 rounded-full opacity-80 ${barColorClass}`}
          style={{
            left: `${loPct}%`,
            width: `${Math.max(1.5, hiPct - loPct)}%`,
          }}
        />
        <div
          className={`absolute top-1/2 h-2 w-0.5 -translate-y-1/2 ${barColorClass}`}
          style={{ left: `${loPct}%` }}
        />
        <div
          className={`absolute top-1/2 h-2 w-0.5 -translate-y-1/2 ${barColorClass}`}
          style={{ left: `${hiPct}%` }}
        />
        <div
          className="absolute top-1/2 h-2.5 w-1 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-[#F3F4F6]"
          style={{ left: `${pointPct}%` }}
        />
      </div>
    </div>
  );
}

function YearlyMonsoonChart({
  yearlyMonsoon,
}: {
  yearlyMonsoon: Record<string, YearlyMonsoonPoint>;
}) {
  const chartHeight = 56;
  const barWidth = 38;
  const gap = 44;
  const leftPad = 26;
  const totalWidth =
    leftPad + TRAJECTORY_YEARS.length * barWidth + (TRAJECTORY_YEARS.length - 1) * gap + 12;

  return (
    <div className={`p-2.5 ${SUBTLE_INNER_SURFACE}`}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 whitespace-nowrap text-[10.5px] font-semibold uppercase tracking-wide text-[#9CA3AF]">
          <TrendingUp
            className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>2023–2026 Monsoon Trajectory</span>
        </span>
        <span className="shrink-0 whitespace-nowrap font-mono text-[10px] tabular-nums text-[#9CA3AF]">
          Water / Valid
        </span>
      </div>

      <svg
        viewBox={`0 0 ${totalWidth} ${chartHeight + 35}`}
        className="h-[95px] w-full overflow-visible"
        role="img"
        aria-label="2023 to 2026 yearly monsoon water frequency bar chart"
      >
        {[0, 0.5, 1].map((tick) => {
          const y = chartHeight - tick * chartHeight + 12;
          return (
            <g key={tick}>
              <line
                x1={leftPad - 4}
                x2={totalWidth - 4}
                y1={y}
                y2={y}
                stroke="rgba(255,255,255,0.1)"
                strokeDasharray={tick > 0 ? "3 3" : undefined}
              />
              <text
                x={0}
                y={y + 3}
                fill="#A3B1C2"
                fontSize="8.5"
                fontFamily="monospace"
              >
                {Math.round(tick * 100)}
              </text>
            </g>
          );
        })}

        {TRAJECTORY_YEARS.map((yr, idx) => {
          const point = yearlyMonsoon[yr] ?? { water: 0, valid: 0, freq: 0 };
          const safeFreq = Math.max(0, Math.min(1, point.freq || 0));
          const barH = Math.max(safeFreq > 0 ? 3 : 1.5, safeFreq * chartHeight);
          const x = leftPad + idx * (barWidth + gap);
          const y = chartHeight - barH + 12;
          const fill =
            point.valid === 0
              ? "#4B5563"
              : safeFreq >= 0.5
                ? "#38BDF8"
                : safeFreq >= 0.2
                  ? "#F59E0B"
                  : "#6B7280";

          return (
            <g key={yr}>
              <rect
                x={x}
                y={y}
                width={barWidth}
                height={barH}
                rx={4}
                fill={fill}
                fillOpacity={point.valid === 0 ? 0.45 : 0.9}
              />
              <text
                x={x + barWidth / 2}
                y={y - 4}
                textAnchor="middle"
                fill="#F3F4F6"
                fontSize="9"
                fontFamily="monospace"
              >
                {point.valid > 0 ? `${Math.round(safeFreq * 100)}%` : "N/A"}
              </text>
              <text
                x={x + barWidth / 2}
                y={chartHeight + 23}
                textAnchor="middle"
                fill="#D1D5DB"
                fontSize="9.5"
                fontWeight="600"
                fontFamily="monospace"
              >
                {yr}
              </text>
              <text
                x={x + barWidth / 2}
                y={chartHeight + 33}
                textAnchor="middle"
                fill="#9CA3AF"
                fontSize="8.5"
                fontFamily="monospace"
              >
                {point.water}/{point.valid}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function AiVoiceBriefPanel({
  queryResult,
  onBriefChange,
}: {
  queryResult: QueryResponse;
  onBriefChange?: (brief: ExplainResponse | null) => void;
}) {
  const [lang, setLang] = useState<ExplainLanguage>("en");
  const [brief, setBrief] = useState<ExplainResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const onBriefChangeRef = useRef(onBriefChange);
  onBriefChangeRef.current = onBriefChange;

  const pixelKey = `${queryResult.telemetry.active_run_id}:${queryResult.telemetry.pixel_row}:${queryResult.telemetry.pixel_col}`;

  useEffect(() => {
    abortRef.current?.abort();
    setBrief(null);
    onBriefChangeRef.current?.(null);
    setError(null);
    setLoading(false);
    setIsPlaying(false);
  }, [pixelKey]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleSelectLanguage = (nextLang: ExplainLanguage) => {
    if (nextLang === lang) return;
    abortRef.current?.abort();
    setLang(nextLang);
    setBrief(null);
    onBriefChangeRef.current?.(null);
    setError(null);
    setLoading(false);
    setIsPlaying(false);
  };

  const handleGenerateBrief = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setIsPlaying(false);
    setError(null);

    try {
      const response = await explainPixel({
        lat: queryResult.lat,
        lon: queryResult.lon,
        city: queryResult.city ?? "bengaluru",
        lang,
        include_audio: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setBrief(response);
      onBriefChangeRef.current?.(response);
      setLoading(false);
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      setLoading(false);
      setError(
        err instanceof Error
          ? err.message
          : "Failed to generate AI voice brief.",
      );
    }
  };

  return (
    <section
      aria-label="AI Voice Brief"
      className={`p-2.5 ${INNER_CARD_SURFACE}`}
    >
      {/* Header + Bilingual Language Toggle */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Volume2
              className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <h3 className="font-heading text-xs font-semibold text-[#F3F4F6]">
              AI Voice Brief
            </h3>
          </div>
          <p className="whitespace-nowrap text-[10px] text-[#9CA3AF]">
            Bedrock Nova Lite · Polly Kajal
          </p>
        </div>

        <div
          role="group"
          aria-label="Brief language"
          className="inline-flex shrink-0 gap-0.5 rounded-full border border-white/[0.09] bg-[#12151A] p-0.5"
        >
          <button
            type="button"
            onClick={() => handleSelectLanguage("en")}
            aria-pressed={lang === "en"}
            className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${TACTILE_BTN} ${
              lang === "en" ? ACTIVE_PILL_STYLE : INACTIVE_SEGMENT_STYLE
            }`}
          >
            English
          </button>
          <button
            type="button"
            onClick={() => handleSelectLanguage("hi")}
            aria-pressed={lang === "hi"}
            className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${TACTILE_BTN} ${
              lang === "hi" ? ACTIVE_PILL_STYLE : INACTIVE_SEGMENT_STYLE
            }`}
          >
            हिन्दी
          </button>
        </div>
      </div>

      {/* Primary Action Button */}
      <button
        type="button"
        onClick={handleGenerateBrief}
        disabled={loading}
        className={`mt-2 flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg bg-[#F3F4F6] px-3 py-1.5 text-xs font-semibold text-[#0A0C0F] hover:bg-white md:min-h-0 ${TACTILE_BTN} ${
          loading ? "animate-pulse cursor-wait motion-reduce:animate-none" : ""
        }`}
      >
        {loading ? (
          <>
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Synthesizing Brief…</span>
          </>
        ) : (
          <>
            <Volume2
              className="h-4 w-4 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Listen to AI Brief</span>
          </>
        )}
      </button>

      {/* Non-blocking Error Banner */}
      {error ? (
        <div
          role="alert"
          className="mt-2 flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200"
        >
          <AlertTriangle
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      ) : null}

      {/* Grounded Brief + Polly Audio Player */}
      {brief ? (
        <div className="mt-2.5 space-y-2 border-t border-white/[0.09] pt-2.5">
          <div className="flex items-start justify-between gap-2">
            <h4 className="font-heading text-xs font-semibold leading-snug text-[#F3F4F6]">
              {cleanBriefText(brief.brief.headline)}
            </h4>
            <div className="flex shrink-0 items-center gap-1.5">
              {isPlaying ? (
                <span
                  role="status"
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse motion-reduce:animate-none" />
                  <span>Playing</span>
                </span>
              ) : null}
              <span className="rounded-full border border-white/[0.09] bg-[#12151A] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                {formatBriefLatencyLabel(
                  brief.telemetry.total_ms,
                  brief.telemetry.cache_hit,
                )}
              </span>
            </div>
          </div>

          <p className="text-[11.5px] leading-relaxed text-[#D1D5DB]">
            {cleanBriefText(brief.brief.summary)}
          </p>

          {brief.audio_url ? (
            <div className="rounded-xl border border-white/[0.09] bg-[#12151A] p-1.5">
              <audio
                key={brief.audio_url}
                controls
                preload="metadata"
                src={brief.audio_url}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                className="h-8 w-full rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60"
              />
            </div>
          ) : null}

          {brief.brief.key_drivers.length > 0 ? (
            <ul className="space-y-0.5 text-[11px] text-[#9CA3AF]">
              {brief.brief.key_drivers.slice(0, 3).map((driver, idx) => (
                <li key={idx} className="flex items-start gap-1.5">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#9CA3AF]" />
                  <span className="leading-snug">{driver}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {brief.brief.recommendation ? (
            <p className="rounded-xl border border-white/[0.09] bg-[#12151A] px-2.5 py-2 text-[11px] leading-snug text-[#D1D5DB]">
              {brief.brief.recommendation}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function PinInspectorLoadingSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading plot hydrology report"
      className="min-h-[430px] space-y-2.5 animate-pulse motion-reduce:animate-none"
    >
      <div className={`space-y-2 p-3 ${INNER_CARD_SURFACE}`}>
        <div className="flex items-center gap-2">
          <div className="h-2 w-2 rounded-full bg-white/20" />
          <div className="h-4 w-44 rounded bg-white/15" />
        </div>
        <div className="h-3 w-full rounded bg-white/10" />
        <div className="h-3 w-5/6 rounded bg-white/10" />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className={`space-y-2 p-2.5 ${INNER_CARD_SURFACE}`}>
          <div className="h-3 w-20 rounded bg-white/10" />
          <div className="h-6 w-12 rounded bg-white/15" />
          <div className="h-1.5 w-full rounded-full bg-white/10" />
        </div>
        <div className={`space-y-2 p-2.5 ${INNER_CARD_SURFACE}`}>
          <div className="h-3 w-24 rounded bg-white/10" />
          <div className="h-6 w-14 rounded bg-white/15" />
          <div className="h-1.5 w-full rounded-full bg-white/10" />
        </div>
      </div>

      <div className={`space-y-2 p-2.5 ${INNER_CARD_SURFACE}`}>
        <div className="flex items-center justify-between">
          <div className="h-3.5 w-24 rounded bg-white/15" />
          <div className="h-5 w-24 rounded-full bg-white/10" />
        </div>
        <div className="h-9 w-full rounded-lg bg-white/15" />
      </div>

      <div className="space-y-1.5">
        <div className="h-9 w-full rounded-lg bg-white/10" />
        <div className="grid grid-cols-2 gap-2">
          <div className="h-9 rounded-lg bg-white/10" />
          <div className="h-9 rounded-lg bg-white/10" />
        </div>
        <div className="h-9 w-full rounded-lg bg-white/10" />
      </div>

      <div className={`h-10 w-full ${INNER_CARD_SURFACE}`} />
    </div>
  );
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function"
    ) {
      return !window.matchMedia("(min-width: 768px)").matches;
    }
    return false;
  });

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mql = window.matchMedia("(min-width: 768px)");
    const update = () => setIsMobile(!mql.matches);
    update();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", update);
      return () => mql.removeEventListener("change", update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, []);

  return isMobile;
}

export function PinInspector({
  isOpen,
  onToggleOpen,
  queryResult,
  isLoading,
  viewMode = "heatmap",
  onFlyToNearestHotspot,
  onCompareSatellite,
}: PinInspectorProps) {
  const isMobile = useIsMobileViewport();
  const [persona, setPersona] = useState<PersonaMode>("homebuyer");
  const [activeBrief, setActiveBrief] = useState<ExplainResponse | null>(null);
  const [evidenceOpen, setEvidenceOpen] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [exported, setExported] = useState<boolean>(false);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const exportTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen || !isMobile) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !document.querySelector(
          '[role="dialog"][aria-label="System X-Ray AWS Pipeline Telemetry"]',
        )
      ) {
        onToggleOpen();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isMobile, onToggleOpen]);

  const pixelKey = queryResult
    ? `${queryResult.telemetry.active_run_id}:${queryResult.telemetry.pixel_row}:${queryResult.telemetry.pixel_col}`
    : "none";

  useEffect(() => {
    setCopied(false);
    setExported(false);
    setPrintNotice(null);
    setActiveBrief(null);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (exportTimerRef.current !== null) {
      window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = null;
    }
  }, [pixelKey]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
    };
  }, []);

  const locationTitle = queryResult
    ? resolvePlotLocationTitle(
        queryResult.lat,
        queryResult.lon,
        BENGALURU_LOCALITIES,
      )
    : "Selected Bengaluru Plot";

  const confMeta = queryResult
    ? getConfidenceBadgeMeta(queryResult.confidence_tier)
    : null;
  const winterVerdict = queryResult
    ? getWinterDecisionVerdict(queryResult, persona)
    : null;
  const showHyacinthNote = shouldShowOpticalHyacinthNote(queryResult);

  if (!isOpen) {
    return (
      <aside
        aria-label="Location Water Report"
        className={`fixed inset-x-3 bottom-3 z-30 flex items-center justify-between gap-2.5 rounded-2xl px-3 py-2 md:inset-x-auto md:bottom-auto md:right-4 md:top-16 md:block md:rounded-lg md:border-0 md:bg-transparent md:p-0 md:shadow-none md:backdrop-blur-none ${GLASS_POPOVER_SURFACE}`}
      >
        <div className="flex min-w-0 items-center gap-2 md:hidden">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${winterVerdict?.dotClass ?? "bg-slate-400"}`}
          />
          <div className="min-w-0 truncate text-xs text-[#F3F4F6]">
            <span className="font-semibold">{locationTitle}</span>
            <span className="mx-1.5 text-[#6B7280]">·</span>
            <span className="text-[#D1D5DB]">
              {winterVerdict?.badgeLabel ?? "Querying plot…"}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleOpen}
          className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium md:min-h-0 md:bg-[#12151A]/92 md:py-2 md:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_8px_24px_rgba(0,0,0,0.45)] md:backdrop-blur-md ${TACTILE_BTN} ${INACTIVE_PILL_STYLE}`}
        >
          <ChevronLeft
            className="hidden h-3.5 w-3.5 shrink-0 text-[#9CA3AF] md:inline-block"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Activity
            className="hidden h-3.5 w-3.5 shrink-0 text-[#9CA3AF] md:inline-block"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="inline-flex items-center gap-1.5 md:hidden">
            <span>Expand Report</span>
            <ChevronUp
              className="h-4 w-4 shrink-0 text-[#9CA3AF]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
          <span className="hidden md:inline">Water Report</span>
        </button>
      </aside>
    );
  }

  const handleCopyPlotLink = async () => {
    if (!queryResult) return;
    const permalink = buildPlotPermalink(
      queryResult.lat,
      queryResult.lon,
      viewMode,
    );
    let success = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(permalink);
        success = true;
      }
    } catch {
      success = false;
    }
    if (!success && typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = permalink;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        success = true;
      } catch {
        success = false;
      } finally {
        document.body.removeChild(ta);
      }
    }
    if (success) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  const handleExportWinterBrief = () => {
    if (!queryResult || !winterVerdict) return;
    const permalink = buildPlotPermalink(
      queryResult.lat,
      queryResult.lon,
      viewMode,
    );
    const memoText = buildWinterBriefText({
      queryResult,
      persona,
      verdict: winterVerdict,
      brief: activeBrief,
      permalink,
    });
    const blob = new Blob([memoText], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `zameentime-winter-brief-r${queryResult.telemetry.pixel_row}-c${queryResult.telemetry.pixel_col}.txt`;
    document.body.appendChild(anchor);
    try {
      anchor.click();
      setExported(true);
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
      exportTimerRef.current = window.setTimeout(() => {
        setExported(false);
        exportTimerRef.current = null;
      }, 2000);
    } finally {
      document.body.removeChild(anchor);
      URL.revokeObjectURL(objectUrl);
    }
  };

  const handlePrintWinterReport = () => {
    if (!queryResult || !winterVerdict) return;
    setPrintNotice(null);
    const permalink = buildPlotPermalink(
      queryResult.lat,
      queryResult.lon,
      viewMode,
    );
    const html = buildPrintableWinterReportHtml({
      queryResult,
      persona,
      verdict: winterVerdict,
      brief: activeBrief,
      permalink,
      locationTitle,
    });
    const printWin = window.open("", "_blank");
    if (!printWin) {
      setPrintNotice(
        "Pop-up blocked by browser — allow pop-ups to print PDF, or use Export .txt.",
      );
      return;
    }
    printWin.opener = null;
    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();
    printWin.print();
  };

  const deltaPctRounded = queryResult
    ? Math.round(queryResult.seasonal_delta * 100)
    : 0;
  const deltaTagText = !queryResult
    ? ""
    : deltaPctRounded > 0
      ? `${formatSignedDeltaPercent(queryResult.seasonal_delta, 0)} surge`
      : deltaPctRounded < 0
        ? `${formatSignedDeltaPercent(queryResult.seasonal_delta, 0)} vs dry`
        : "0% change";

  const deltaTagColor = !queryResult
    ? "text-[#9CA3AF]"
    : queryResult.seasonal_delta >= 0.25
      ? "text-red-400"
      : queryResult.seasonal_delta >= 0.1
        ? "text-amber-400"
        : "text-[#9CA3AF]";

  const dryBarWidth =
    queryResult && queryResult.dry_freq > 0
      ? Math.max(3, Math.min(100, queryResult.dry_freq * 100))
      : 0;
  const monsoonBarWidth =
    queryResult && queryResult.monsoon_freq > 0
      ? Math.max(3, Math.min(100, queryResult.monsoon_freq * 100))
      : 0;
  const monsoonBarColor = !queryResult
    ? "bg-slate-400"
    : queryResult.risk_class === "HIGH_SEASONAL_EXPANSION"
      ? "bg-red-500"
      : queryResult.risk_class === "PERMANENT_WATER"
        ? "bg-blue-500"
        : queryResult.risk_class === "MODERATE_SEASONAL_WATER"
          ? "bg-amber-500"
          : "bg-emerald-500";

  const drawerClassName =
    "fixed inset-x-3 bottom-3 z-40 flex max-h-[72vh] flex-col overflow-hidden rounded-2xl border border-white/[0.09] hover:border-white/[0.18] bg-[#12151A]/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_16px_48px_rgba(0,0,0,0.65)] backdrop-blur-xl transition-colors duration-150 md:inset-x-auto md:bottom-4 md:right-4 md:top-16 md:z-30 md:max-h-none md:w-[348px] md:bg-[#12151A]/92 lg:w-[372px]";

  const drawerContent = (
    <>
      {/* Compact Header + Audience Segmented Control */}
      <div className="border-b border-white/[0.09] px-3.5 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-heading truncate text-sm font-bold tracking-tight text-[#F3F4F6]">
              {locationTitle}
            </h2>
            <p
              className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[#9CA3AF]"
              title={
                queryResult
                  ? `Queried WGS84: ${queryResult.lat.toFixed(5)}, ${queryResult.lon.toFixed(5)} · Snapped 20m center: ${queryResult.pixel_lat.toFixed(5)}, ${queryResult.pixel_lon.toFixed(5)}`
                  : undefined
              }
            >
              {isLoading
                ? "Querying 20m Sentinel-2 plot…"
                : queryResult
                  ? formatCompactLatLon(
                      queryResult.pixel_lat,
                      queryResult.pixel_lon,
                    )
                  : "Querying 20m Sentinel-2 grid…"}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isLoading ? (
              <Loader2
                aria-label="Refreshing water data"
                className="h-3.5 w-3.5 shrink-0 animate-spin text-[#9CA3AF]"
                strokeWidth={1.75}
              />
            ) : null}
            <button
              type="button"
              onClick={onToggleOpen}
              aria-label="Close water report"
              className={`inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-white/[0.09] bg-[#1A1F27] p-1 text-[#9CA3AF] hover:border-white/[0.18] hover:text-white md:min-h-0 md:min-w-0 ${TACTILE_BTN}`}
            >
              <X
                className="h-4 w-4 shrink-0 md:hidden"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <ChevronRight
                className="hidden h-4 w-4 shrink-0 md:block"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div
          role="group"
          aria-label="Audience perspective"
          className="mt-2 grid grid-cols-2 gap-1 rounded-full border border-white/[0.09] bg-[#1A1F27] p-0.5"
        >
          <button
            type="button"
            onClick={() => setPersona("homebuyer")}
            aria-pressed={persona === "homebuyer"}
            className={`min-h-[40px] rounded-full px-2 py-1 text-[11px] font-semibold md:min-h-0 ${TACTILE_BTN} ${
              persona === "homebuyer" ? ACTIVE_PILL_STYLE : INACTIVE_SEGMENT_STYLE
            }`}
          >
            Renting / Buying
          </button>
          <button
            type="button"
            onClick={() => setPersona("civic")}
            aria-pressed={persona === "civic"}
            className={`min-h-[40px] rounded-full px-2 py-1 text-[11px] font-semibold md:min-h-0 ${TACTILE_BTN} ${
              persona === "civic" ? ACTIVE_PILL_STYLE : INACTIVE_SEGMENT_STYLE
            }`}
          >
            City Planner
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="zt-scroll flex-1 space-y-2.5 overflow-y-auto px-3.5 py-2.5">
        {isLoading || !queryResult ? (
          <PinInspectorLoadingSkeleton />
        ) : (
          <>
            {/* Level 1: Winter Verdict Card */}
            {winterVerdict ? (
              <section
                aria-label="Winter decision verdict"
                className={`rounded-xl p-3 ${winterVerdict.cardClass}`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${winterVerdict.dotClass}`}
                  />
                  <h3 className="font-heading text-sm font-bold leading-snug text-[#F3F4F6]">
                    {winterVerdict.badgeLabel}
                  </h3>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#D1D5DB]">
                  {winterVerdict.headlineCopy}
                </p>
              </section>
            ) : null}

            {/* Level 1: Simple Dry vs. Monsoon Comparison Row */}
            <div className="grid grid-cols-2 gap-2">
              <div className={`p-2.5 ${INNER_CARD_SURFACE}`}>
                <div className="text-[11px] font-medium text-[#9CA3AF]">
                  Dry Winter (Now)
                </div>
                <div className="mt-1 font-mono text-2xl font-bold leading-none tabular-nums text-[#F3F4F6]">
                  {formatPercent(queryResult.dry_freq, 0)}
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`h-full rounded-full ${
                      queryResult.dry_freq >= 0.3
                        ? "bg-blue-500"
                        : "bg-slate-400"
                    }`}
                    style={{ width: `${dryBarWidth}%` }}
                  />
                </div>
              </div>

              <div className={`p-2.5 ${INNER_CARD_SURFACE}`}>
                <div className="text-[11px] font-medium text-[#9CA3AF]">
                  Monsoon (Jun–Nov)
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-1.5">
                  <span className="font-mono text-2xl font-bold leading-none tabular-nums text-[#F3F4F6]">
                    {formatPercent(queryResult.monsoon_freq, 0)}
                  </span>
                  <span
                    className={`font-mono text-[10.5px] font-medium tabular-nums ${deltaTagColor}`}
                  >
                    {deltaTagText}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`h-full rounded-full ${monsoonBarColor}`}
                    style={{ width: `${monsoonBarWidth}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Level 1: AI Voice Brief Card */}
            <AiVoiceBriefPanel
              queryResult={queryResult}
              onBriefChange={setActiveBrief}
            />

            {/* Level 1: Action Row */}
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() =>
                  onCompareSatellite?.(
                    queryResult.pixel_lat,
                    queryResult.pixel_lon,
                  )
                }
                className={`flex min-h-[40px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-medium md:min-h-0 ${TACTILE_BTN} ${INACTIVE_PILL_STYLE}`}
              >
                <SplitSquareHorizontal
                  className="h-4 w-4 shrink-0 text-[#9CA3AF]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Compare Dry vs. Monsoon</span>
                <ArrowRight
                  className="h-4 w-4 shrink-0 text-[#9CA3AF]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleCopyPlotLink}
                  className={`flex min-h-[40px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium md:min-h-0 ${TACTILE_BTN} ${
                    copied
                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                      : "border-white/[0.09] bg-[#1A1F27] text-[#D1D5DB] hover:border-white/[0.18] hover:text-white"
                  }`}
                >
                  {copied ? (
                    <>
                      <Check
                        className="h-4 w-4 shrink-0 text-emerald-400"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Link2
                        className="h-4 w-4 shrink-0 text-[#9CA3AF]"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Copy Deep Link</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleExportWinterBrief}
                  className={`flex min-h-[40px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium md:min-h-0 ${TACTILE_BTN} ${
                    exported
                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                      : "border-white/[0.09] bg-[#1A1F27] text-[#D1D5DB] hover:border-white/[0.18] hover:text-white"
                  }`}
                >
                  {exported ? (
                    <>
                      <Check
                        className="h-4 w-4 shrink-0 text-emerald-400"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Saved</span>
                    </>
                  ) : (
                    <>
                      <Download
                        className="h-4 w-4 shrink-0 text-[#9CA3AF]"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Export .txt</span>
                    </>
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={handlePrintWinterReport}
                className={`flex min-h-[40px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.09] bg-[#1A1F27] px-2.5 py-1.5 text-xs font-medium text-[#D1D5DB] hover:border-white/[0.18] hover:text-white md:min-h-0 ${TACTILE_BTN}`}
              >
                <Printer
                  className="h-4 w-4 shrink-0 text-[#9CA3AF]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Print Winter Report</span>
              </button>

              {printNotice ? (
                <div
                  role="status"
                  className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200"
                >
                  {printNotice}
                </div>
              ) : null}
            </div>

            {/* Level 2: Expandable Evidence Accordion (Default Collapsed) */}
            <div className={INNER_CARD_SURFACE}>
              <button
                type="button"
                aria-expanded={evidenceOpen}
                aria-controls="satellite-evidence-panel"
                onClick={() => setEvidenceOpen((open) => !open)}
                className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-[#F3F4F6] hover:bg-white/[0.03] md:min-h-0 ${TACTILE_BTN}`}
              >
                <span>Satellite Evidence &amp; 4-Year Trend</span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#9CA3AF] transition-transform duration-200 ${
                    evidenceOpen ? "rotate-180" : ""
                  }`}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>

              {evidenceOpen ? (
                <div
                  id="satellite-evidence-panel"
                  className="space-y-2.5 border-t border-white/[0.09] p-2.5"
                >
                  {/* 2023–2026 Monsoon Trajectory */}
                  <YearlyMonsoonChart yearlyMonsoon={queryResult.yearly_monsoon} />

                  {/* Statistical Confidence (95% Wilson CI + Pass Counts) */}
                  <div className={`space-y-2 p-2.5 ${SUBTLE_INNER_SURFACE}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="cursor-help whitespace-nowrap text-[10.5px] font-semibold uppercase tracking-wide text-[#9CA3AF]"
                        title={WILSON_CI_TOOLTIP}
                      >
                        Likely Range (95% Wilson CI)
                      </span>
                      {confMeta ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-white/[0.09] bg-[#1A1F27] px-2 py-0.5 font-mono text-[9px] font-medium text-[#D1D5DB]">
                          {confMeta.label}
                        </span>
                      ) : null}
                    </div>

                    <WilsonConfidenceRow
                      label="Monsoon"
                      barColorClass={monsoonBarColor}
                      freq={queryResult.monsoon_freq}
                      waterCount={queryResult.monsoon_water_count}
                      validCount={queryResult.monsoon_valid_count}
                      wilsonCi={queryResult.monsoon_wilson_ci}
                    />

                    <WilsonConfidenceRow
                      label="Dry"
                      barColorClass="bg-blue-400"
                      freq={queryResult.dry_freq}
                      waterCount={queryResult.dry_water_count}
                      validCount={queryResult.dry_valid_count}
                      wilsonCi={queryResult.dry_wilson_ci}
                    />
                  </div>

                  {/* Surrounding 60m + Raw 20m Grid Cell Index */}
                  <div className="grid grid-cols-2 gap-2">
                    <div className={`p-2.5 ${SUBTLE_INNER_SURFACE}`}>
                      <div className="text-[10.5px] font-medium text-[#9CA3AF]">
                        Surrounding 60m
                      </div>
                      <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-[#F3F4F6]">
                        {formatPercent(
                          queryResult.neighborhood_60m_mean_monsoon_freq,
                        )}
                      </div>
                      <div className="text-[10px] text-[#9CA3AF]">
                        3×3 window mean
                      </div>
                    </div>

                    <div className={`p-2.5 ${SUBTLE_INNER_SURFACE}`}>
                      <div className="text-[10.5px] font-medium text-[#9CA3AF]">
                        20m Grid Index
                      </div>
                      <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#F3F4F6]">
                        Cell r{queryResult.telemetry.pixel_row}, c
                        {queryResult.telemetry.pixel_col}
                      </div>
                      <div
                        className="mt-0.5 whitespace-nowrap font-mono text-[9px] tracking-tight tabular-nums text-[#9CA3AF]"
                        title={queryResult.telemetry.active_run_id}
                      >
                        {queryResult.telemetry.active_run_id}
                      </div>
                    </div>
                  </div>

                  {/* Nearest Flood Zone */}
                  {queryResult.nearest_hotspot ? (
                    <button
                      type="button"
                      onClick={() =>
                        onFlyToNearestHotspot(
                          queryResult.nearest_hotspot!.centroid_lat,
                          queryResult.nearest_hotspot!.centroid_lon,
                          queryResult.nearest_hotspot!.id,
                        )
                      }
                      className={`flex w-full items-center justify-between px-2.5 py-2 text-left hover:border-white/[0.18] hover:bg-[#222832] ${SUBTLE_INNER_SURFACE} ${TACTILE_BTN}`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#F3F4F6]">
                          <Flame
                            className="h-3.5 w-3.5 shrink-0 text-amber-400"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            Nearest Flood Zone · {queryResult.nearest_hotspot.id}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                          {queryResult.nearest_hotspot.area_hectares.toFixed(2)}{" "}
                          ha ·{" "}
                          {formatSignedDeltaPercent(
                            queryResult.nearest_hotspot.mean_seasonal_delta,
                          )}{" "}
                          surge
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-mono text-xs font-semibold tabular-nums text-amber-300">
                          {queryResult.nearest_hotspot.distance_km.toFixed(2)} km
                        </div>
                        <div className="inline-flex items-center justify-end gap-1 text-[10px] text-[#9CA3AF]">
                          <span>Fly to</span>
                          <ArrowRight
                            className="h-3 w-3 shrink-0"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        </div>
                      </div>
                    </button>
                  ) : null}

                  {/* Optical Honesty Note (Bellandur/Varthur Hyacinth & Foam) */}
                  {showHyacinthNote ? (
                    <div
                      role="note"
                      className={`px-2.5 py-2 text-[11px] leading-relaxed text-[#9CA3AF] ${SUBTLE_INNER_SURFACE}`}
                    >
                      Optical note: Sentinel-2 tracks open surface water. Dense
                      water hyacinth or lake foam can temporarily mask open
                      water in some years—use Before / After Satellite above to
                      inspect visually.
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>

      {/* Single-Line Provenance Footer */}
      <div className="border-t border-white/[0.09] bg-[#12151A] px-3.5 py-2">
        <div className="truncate font-mono text-[10px] tabular-nums text-[#9CA3AF]">
          {queryResult
            ? `Sentinel-2 20m · AWS S3 read: ${queryResult.telemetry.cog_read_ms.toFixed(1)}ms · ${
                queryResult.telemetry.mvcc_cache_hit ? "MVCC Hit" : "Live"
              }`
            : "Sentinel-2 20m · Querying AWS S3…"}
        </div>
      </div>
    </>
  );

  if (isMobile) {
    return (
      <>
        <div
          aria-hidden="true"
          data-testid="pin-inspector-backdrop"
          onClick={onToggleOpen}
          className="fixed inset-0 z-[35] bg-black/60 backdrop-blur-[1px] md:hidden"
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Location Water Report"
          className={drawerClassName}
        >
          {drawerContent}
        </div>
      </>
    );
  }

  return (
    <aside aria-label="Location Water Report" className={drawerClassName}>
      {drawerContent}
    </aside>
  );
}
