import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Cpu,
  Flame,
  Loader2,
  Sparkles,
  TrendingUp,
  Volume2,
} from "lucide-react";
import { explainPixel } from "../api/client";
import type {
  ExplainLanguage,
  ExplainResponse,
  QueryResponse,
  YearlyMonsoonPoint,
} from "../types/atlas";
import {
  formatPercent,
  formatSignedDeltaPercent,
  formatWilsonRange,
  getConfidenceBadgeMeta,
  getRiskBadgeMeta,
} from "../utils/format";

interface PinInspectorProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  queryResult: QueryResponse | null;
  isLoading: boolean;
  onFlyToNearestHotspot: (lat: number, lon: number, id: string) => void;
}

const TRAJECTORY_YEARS = ["2023", "2024", "2025", "2026"] as const;

function SeasonComparisonCard({
  title,
  accentClass,
  barColorClass,
  freq,
  waterCount,
  validCount,
  wilsonCi,
}: {
  title: string;
  accentClass: string;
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
    <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
      <div className="flex items-center justify-between">
        <span className={`text-[11px] font-semibold uppercase tracking-wider ${accentClass}`}>
          {title}
        </span>
        <span className="font-mono text-[11px] text-slate-400">
          {waterCount}/{validCount} passes
        </span>
      </div>

      <div className="mt-1 flex items-baseline justify-between">
        <span className="font-mono text-xl font-bold text-slate-100">
          {formatPercent(freq)}
        </span>
        <span className="font-mono text-[10px] text-slate-400">
          95% CI {formatWilsonRange(wilsonCi)}
        </span>
      </div>

      {/* Visual 95% Wilson CI Whisker Track */}
      <div
        className="relative mt-2 h-2.5 w-full rounded-full bg-slate-800/90"
        title={`95% Wilson CI: ${formatWilsonRange(wilsonCi)}`}
      >
        <div
          className={`absolute top-1/2 h-1 -translate-y-1/2 rounded-full opacity-80 ${barColorClass}`}
          style={{
            left: `${loPct}%`,
            width: `${Math.max(1.5, hiPct - loPct)}%`,
          }}
        />
        <div
          className={`absolute top-1/2 h-2.5 w-0.5 -translate-y-1/2 ${barColorClass}`}
          style={{ left: `${loPct}%` }}
        />
        <div
          className={`absolute top-1/2 h-2.5 w-0.5 -translate-y-1/2 ${barColorClass}`}
          style={{ left: `${hiPct}%` }}
        />
        <div
          className="absolute top-1/2 h-3 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-sm border border-slate-950 bg-white shadow"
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
  const chartHeight = 82;
  const barWidth = 34;
  const gap = 36;
  const leftPad = 24;
  const totalWidth = leftPad + TRAJECTORY_YEARS.length * barWidth + (TRAJECTORY_YEARS.length - 1) * gap + 12;

  return (
    <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          <TrendingUp className="h-3.5 w-3.5 text-cyan-400" />
          <span>2023–2026 Monsoon Trajectory</span>
        </span>
        <span className="font-mono text-[10px] text-slate-500">Water / Valid</span>
      </div>

      <svg
        viewBox={`0 0 ${totalWidth} ${chartHeight + 34}`}
        className="w-full overflow-visible"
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
                stroke="rgba(148,163,184,0.16)"
                strokeDasharray={tick > 0 ? "3 3" : undefined}
              />
              <text
                x={0}
                y={y + 3}
                fill="rgba(148,163,184,0.65)"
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
              ? "#475569"
              : safeFreq >= 0.5
                ? "#22d3ee"
                : safeFreq >= 0.2
                  ? "#f59e0b"
                  : "#64748b";

          return (
            <g key={yr}>
              <rect
                x={x}
                y={y}
                width={barWidth}
                height={barH}
                rx={4}
                fill={fill}
                fillOpacity={point.valid === 0 ? 0.45 : 0.88}
              />
              <text
                x={x + barWidth / 2}
                y={y - 4}
                textAnchor="middle"
                fill="#e2e8f0"
                fontSize="9"
                fontFamily="monospace"
              >
                {point.valid > 0 ? `${Math.round(safeFreq * 100)}%` : "N/A"}
              </text>
              <text
                x={x + barWidth / 2}
                y={chartHeight + 24}
                textAnchor="middle"
                fill="#cbd5e1"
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
                fill="#94a3b8"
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

function AiHydrologistBriefPanel({
  queryResult,
}: {
  queryResult: QueryResponse;
}) {
  const [lang, setLang] = useState<ExplainLanguage>("en");
  const [brief, setBrief] = useState<ExplainResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const pixelKey = `${queryResult.telemetry.active_run_id}:${queryResult.telemetry.pixel_row}:${queryResult.telemetry.pixel_col}`;

  useEffect(() => {
    abortRef.current?.abort();
    setBrief(null);
    setError(null);
    setLoading(false);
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
    setError(null);
    setLoading(false);
  };

  const handleGenerateBrief = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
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
      setLoading(false);
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      setLoading(false);
      setError(
        err instanceof Error
          ? err.message
          : "Failed to generate AI Hydrologist brief.",
      );
    }
  };

  return (
    <section
      aria-label="AI Hydrologist Brief"
      className="rounded-lg border border-cyan-500/30 bg-slate-900/70 p-3 shadow-[0_0_24px_rgba(34,211,238,0.06)]"
    >
      {/* Header + Bilingual Language Pill Toggle */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-cyan-200">
            AI Hydrologist Brief
          </h3>
        </div>

        <div
          role="group"
          aria-label="Brief language"
          className="inline-flex rounded-full border border-slate-700/80 bg-slate-950/90 p-0.5"
        >
          <button
            type="button"
            onClick={() => handleSelectLanguage("en")}
            aria-pressed={lang === "en"}
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
              lang === "en"
                ? "bg-cyan-500/20 text-cyan-200 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.45)]"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            English
          </button>
          <button
            type="button"
            onClick={() => handleSelectLanguage("hi")}
            aria-pressed={lang === "hi"}
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
              lang === "hi"
                ? "bg-cyan-500/20 text-cyan-200 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.45)]"
                : "text-slate-400 hover:text-slate-200"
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
        className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-100 transition hover:border-cyan-400 hover:bg-cyan-500/25 disabled:cursor-wait disabled:opacity-70"
      >
        {loading ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
            <span>Synthesizing Brief &amp; Audio…</span>
          </>
        ) : (
          <>
            <Sparkles className="h-3.5 w-3.5 text-cyan-300" />
            <span>Generate Brief &amp; Audio</span>
          </>
        )}
      </button>

      {/* Non-blocking Error Banner */}
      {error ? (
        <div
          role="alert"
          className="mt-2.5 flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      ) : null}

      {/* Grounded Brief + Polly Audio Player */}
      {brief ? (
        <div className="mt-3 space-y-2.5 border-t border-slate-800/80 pt-2.5">
          <h4 className="text-xs font-bold leading-snug text-slate-100">
            {brief.brief.headline}
          </h4>

          <p className="text-[11.5px] leading-relaxed text-slate-300">
            {brief.brief.summary}
          </p>

          {brief.brief.key_drivers.length > 0 ? (
            <ul className="space-y-1 text-[11px] text-slate-300">
              {brief.brief.key_drivers.map((driver, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400" />
                  <span className="leading-snug">{driver}</span>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2 text-[11px] text-emerald-100">
            <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              <span>Recommendation</span>
            </div>
            <p className="leading-relaxed">{brief.brief.recommendation}</p>
          </div>

          {brief.audio_url ? (
            <div className="rounded-md border border-slate-800 bg-slate-950/80 p-2">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold text-cyan-300">
                <Volume2 className="h-3.5 w-3.5" />
                <span>Voice Brief · Amazon Polly (Kajal Neural)</span>
              </div>
              <audio
                key={brief.audio_url}
                controls
                preload="metadata"
                src={brief.audio_url}
                className="mt-1.5 h-8 w-full"
              />
            </div>
          ) : null}

          <div className="truncate font-mono text-[9.5px] text-slate-400">
            {brief.telemetry.model_id} · Bedrock{" "}
            {Math.round(brief.telemetry.bedrock_ms)}ms · Polly{" "}
            {Math.round(brief.telemetry.polly_ms)}ms · Cache{" "}
            {brief.telemetry.cache_hit ? "HIT" : "MISS"}
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function PinInspector({
  isOpen,
  onToggleOpen,
  queryResult,
  isLoading,
  onFlyToNearestHotspot,
}: PinInspectorProps) {
  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={onToggleOpen}
        aria-label="Open pixel hydrology inspector"
        className="fixed right-4 top-16 z-30 flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950/88 px-3 py-2 text-xs font-medium text-slate-200 shadow-xl backdrop-blur-md transition hover:border-cyan-400/50 hover:text-cyan-200"
      >
        <ChevronLeft className="h-3.5 w-3.5 text-slate-400" />
        <Activity className="h-3.5 w-3.5 text-cyan-400" />
        <span>Pixel Inspector</span>
      </button>
    );
  }

  const riskMeta = queryResult ? getRiskBadgeMeta(queryResult.risk_class) : null;
  const confMeta = queryResult
    ? getConfidenceBadgeMeta(queryResult.confidence_tier)
    : null;

  return (
    <aside
      aria-label="Pixel hydrology and serve-plane latency inspector"
      className="fixed bottom-4 right-4 top-16 z-30 flex w-[372px] flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/88 shadow-[0_20px_50px_rgba(0,0,0,0.65)] backdrop-blur-xl"
    >
      {/* Inspector Header */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Compass className="h-4 w-4 text-cyan-400" />
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Pixel Hydrology Inspector
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
          ) : null}
          <button
            type="button"
            onClick={onToggleOpen}
            aria-label="Collapse right inspector"
            className="rounded-md border border-slate-800 bg-slate-900/70 p-1 text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="zt-scroll flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
        {!queryResult ? (
          <div className="flex h-48 flex-col items-center justify-center gap-2 rounded-lg border border-slate-800/70 bg-slate-900/40 p-4 text-center">
            <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
            <p className="text-xs text-slate-300">
              Querying 12-band Master COG on S3 via{" "}
              <code className="font-mono text-cyan-300">/vsis3/</code>…
            </p>
          </div>
        ) : (
          <>
            {/* Coordinates + Snapped Grid Cell + Risk/Confidence Badges */}
            <div className="rounded-lg border border-slate-800/80 bg-slate-900/65 p-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {riskMeta ? (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold tracking-wide ${riskMeta.badgeClass}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${riskMeta.dotClass}`} />
                    {riskMeta.shortLabel}
                  </span>
                ) : null}
                {confMeta ? (
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${confMeta.badgeClass}`}
                  >
                    {confMeta.label}
                  </span>
                ) : null}
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded border border-slate-800/70 bg-slate-950/60 px-2 py-1.5">
                  <div className="text-[10px] text-slate-400">Queried WGS84</div>
                  <div className="mt-0.5 font-mono text-slate-200">
                    {queryResult.lat.toFixed(5)}, {queryResult.lon.toFixed(5)}
                  </div>
                </div>
                <div className="rounded border border-slate-800/70 bg-slate-950/60 px-2 py-1.5">
                  <div className="text-[10px] text-slate-400">20m Grid Cell</div>
                  <div className="mt-0.5 font-mono text-cyan-300">
                    r{queryResult.telemetry.pixel_row} · c{queryResult.telemetry.pixel_col}
                  </div>
                </div>
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                <span>Snapped pixel center</span>
                <span className="font-mono text-slate-300">
                  {queryResult.pixel_lat.toFixed(5)}, {queryResult.pixel_lon.toFixed(5)}
                </span>
              </div>
            </div>

            {/* Monsoon vs Dry Cards + Delta + 60m Neighborhood */}
            <div className="grid grid-cols-1 gap-2">
              <SeasonComparisonCard
                title="Monsoon Frequency"
                accentClass="text-cyan-300"
                barColorClass="bg-cyan-400"
                freq={queryResult.monsoon_freq}
                waterCount={queryResult.monsoon_water_count}
                validCount={queryResult.monsoon_valid_count}
                wilsonCi={queryResult.monsoon_wilson_ci}
              />
              <SeasonComparisonCard
                title="Dry Baseline Frequency"
                accentClass="text-blue-300"
                barColorClass="bg-blue-400"
                freq={queryResult.dry_freq}
                waterCount={queryResult.dry_water_count}
                validCount={queryResult.dry_valid_count}
                wilsonCi={queryResult.dry_wilson_ci}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Seasonal Delta
                </div>
                <div
                  className={`mt-1 font-mono text-lg font-bold ${
                    queryResult.seasonal_delta >= 0.25
                      ? "text-rose-300"
                      : queryResult.seasonal_delta >= 0.1
                        ? "text-amber-300"
                        : "text-slate-200"
                  }`}
                >
                  {formatSignedDeltaPercent(queryResult.seasonal_delta)}
                </div>
                <div className="text-[10px] text-slate-500">Monsoon − Dry</div>
              </div>

              <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  60m Neighborhood
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-cyan-300">
                  {formatPercent(queryResult.neighborhood_60m_mean_monsoon_freq)}
                </div>
                <div className="text-[10px] text-slate-500">3×3 window mean</div>
              </div>
            </div>

            {/* 2023–2026 Yearly Monsoon Trajectory */}
            <YearlyMonsoonChart yearlyMonsoon={queryResult.yearly_monsoon} />

            {/* Nearest Hotspot Card */}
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
                className="flex w-full items-center justify-between rounded-lg border border-amber-500/35 bg-amber-500/8 px-3 py-2 text-left transition hover:border-amber-400/70 hover:bg-amber-500/14"
              >
                <div>
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
                    <Flame className="h-3.5 w-3.5 text-amber-400" />
                    <span>Nearest Hotspot · {queryResult.nearest_hotspot.id}</span>
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                    {queryResult.nearest_hotspot.area_hectares.toFixed(2)} ha ·{" "}
                    {formatSignedDeltaPercent(
                      queryResult.nearest_hotspot.mean_seasonal_delta,
                    )}{" "}
                    delta
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-xs font-semibold text-amber-300">
                    {queryResult.nearest_hotspot.distance_km.toFixed(2)} km
                  </div>
                  <div className="text-[10px] text-amber-200/70">Fly to →</div>
                </div>
              </button>
            ) : null}

            {/* Grounded Bilingual AI Hydrologist & Polly Voice Brief */}
            <AiHydrologistBriefPanel queryResult={queryResult} />
          </>
        )}
      </div>

      {/* Live Serve-Plane Telemetry Footer */}
      <div className="border-t border-slate-800/90 bg-slate-950/95 px-3.5 py-2.5">
        <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          <span className="flex items-center gap-1.5">
            <Cpu className="h-3 w-3 text-emerald-400" />
            Live Serve-Plane Telemetry
          </span>
          <span
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
              queryResult?.telemetry.mvcc_cache_hit
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-amber-500/15 text-amber-300"
            }`}
          >
            MVCC Cache: {queryResult?.telemetry.mvcc_cache_hit ? "HIT" : "MISS"}
          </span>
        </div>
        {queryResult ? (
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[10px] text-slate-300">
            <div>
              COG Byte-Range:{" "}
              <span className="text-cyan-300">
                {queryResult.telemetry.cog_read_ms.toFixed(2)} ms
              </span>
            </div>
            <div className="text-right">
              Total Lambda:{" "}
              <span className="text-emerald-300">
                {queryResult.telemetry.total_ms.toFixed(2)} ms
              </span>
            </div>
            <div className="col-span-2 truncate text-slate-400">
              Run:{" "}
              <span className="text-slate-200">
                {queryResult.telemetry.active_run_id}
              </span>
            </div>
          </div>
        ) : (
          <div className="font-mono text-[10px] text-slate-500">
            Awaiting COG byte-range query…
          </div>
        )}
      </div>
    </aside>
  );
}
