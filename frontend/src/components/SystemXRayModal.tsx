import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Coins,
  Cpu,
  Database,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { fetchRuns } from "../api/client";
import type { RunsResponse } from "../types/atlas";
import {
  formatCalibrationName,
  formatPercent,
  formatSceneBadgeLabel,
  formatWilsonRange,
} from "../utils/format";
import {
  INACTIVE_PILL_STYLE,
  INNER_CARD_SURFACE,
  TACTILE_BTN,
} from "../utils/uiStyles";

interface SystemXRayModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const ARCHITECTURE_STEPS = [
  "STAC Planner",
  "S3 Claim-Check",
  "Step Functions Distributed Map (50x)",
  "SCL Pushdown Workers",
  "Commutative Monoid Reducer",
  "12-Band Master COG + Atomic DynamoDB MVCC Swap",
  "Sub-50ms /vsis3/ Serve API",
];

const YEAR_KEYS = ["2023", "2024", "2025", "2026"] as const;

const FINOPS_ECONOMICS = [
  {
    metric: "~$0.08 / City Refresh",
    detail: "43.7 GB scanned in 27.1s @ 50x concurrency",
    accentClass: "text-emerald-300",
  },
  {
    metric: "~$0.002 / 1K Pin Reads",
    detail: "O(1) /vsis3/ 256×256 COG byte-range",
    accentClass: "text-cyan-300",
  },
  {
    metric: "54% I/O Eliminated",
    detail: "45 spectral bands skipped via SCL pushdown",
    accentClass: "text-amber-300",
  },
  {
    metric: "$0 Repeat AI/Voice",
    detail: "S3 per-run_id memoization -> ~60ms warm S3 cache hit",
    accentClass: "text-emerald-300",
  },
] as const;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function SystemXRayModal({ isOpen, onClose }: SystemXRayModalProps) {
  const [runsData, setRunsData] = useState<RunsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchRuns("bengaluru", controller.signal)
      .then((data) => {
        setRunsData(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load run telemetry");
        setLoading(false);
      });

    return () => controller.abort();
  }, [isOpen, refreshNonce]);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previouslyFocusedRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      closeButtonRef.current?.focus();
    } else if (!isOpen && wasOpenRef.current) {
      previouslyFocusedRef.current?.focus();
      previouslyFocusedRef.current = null;
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !dialogRef.current) return;

      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter(
        (el) =>
          !el.hasAttribute("disabled") &&
          el.getAttribute("aria-hidden") !== "true" &&
          el.tabIndex >= 0,
      );
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (!active || !dialogRef.current.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const tel = runsData?.telemetry;
  const calibration = runsData?.meta?.calibration_validation ?? {};
  const calibrationEntries = Object.entries(calibration);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="System X-Ray AWS Pipeline Telemetry"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#12151A] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_24px_64px_rgba(0,0,0,0.8)] transition-colors duration-150 hover:border-white/[0.18]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="sticky top-0 z-10 flex shrink-0 items-center justify-between border-b border-white/[0.09] bg-[#12151A] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <Cpu
                className="h-4 w-4 shrink-0 text-[#9CA3AF]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <h2 className="font-heading text-sm font-semibold tracking-tight text-[#F3F4F6]">
                System X-Ray · Live AWS Batch &amp; Serve-Plane Telemetry
              </h2>
              {runsData ? (
                <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] tabular-nums text-emerald-300">
                  {runsData.active_run_id}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs text-[#9CA3AF]">
              Verified DynamoDB <code className="font-mono text-[#F3F4F6]">RUN#META</code> +{" "}
              <code className="font-mono text-[#F3F4F6]">GET /v1/runs</code>
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              disabled={loading}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium md:min-h-0 ${TACTILE_BTN} ${INACTIVE_PILL_STYLE}`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${loading ? "animate-spin" : ""}`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label="Close System X-Ray modal"
              className={`inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-white/[0.09] bg-[#1A1F27] p-1.5 text-[#9CA3AF] hover:border-white/[0.18] hover:text-white md:min-h-0 md:min-w-0 ${TACTILE_BTN}`}
            >
              <X className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div
          ref={bodyRef}
          tabIndex={0}
          role="region"
          aria-label="System X-Ray Telemetry Details"
          className="zt-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-5 pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40"
        >
          {loading && !runsData ? (
            <div className="flex h-48 items-center justify-center gap-2 text-sm text-[#9CA3AF]">
              <Loader2
                className="h-5 w-5 shrink-0 animate-spin text-[#F3F4F6]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Fetching pipeline telemetry from AWS us-west-2…</span>
            </div>
          ) : error && !runsData ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
              {error}
            </div>
          ) : runsData && tel ? (
            <>
              {/* Live KPI Strip */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                <div className={`p-3 ${INNER_CARD_SURFACE}`}>
                  <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
                    Scenes Planned
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#F3F4F6]">
                    {tel.planned}
                  </div>
                  <div className="mt-1 text-[10px] tabular-nums text-[#9CA3AF]">
                    {tel.processed} processed · {tel.skipped_cloudy} cloudy
                  </div>
                </div>

                <div className={`p-3 ${INNER_CARD_SURFACE}`}>
                  <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
                    Archive Scanned
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#F3F4F6]">
                    {tel.archive_gb_scanned.toFixed(2)}{" "}
                    <span className="text-sm font-semibold text-[#9CA3AF]">GB</span>
                  </div>
                  <div className="mt-1 text-[10px] text-[#9CA3AF]">
                    Sentinel-2 L2A STAC COGs
                  </div>
                </div>

                <div className={`p-3 ${INNER_CARD_SURFACE}`}>
                  <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
                    Bands Skipped (SCL)
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-300">
                    {tel.bands_saved_by_scl_pushdown}
                  </div>
                  <div className="mt-1 text-[10px] text-[#9CA3AF]">
                    Spectral bands saved by pushdown
                  </div>
                </div>

                <div className={`p-3 ${INNER_CARD_SURFACE}`}>
                  <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
                    Concurrency
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-300">
                    {tel.concurrency}x
                  </div>
                  <div className="mt-1 text-[10px] tabular-nums text-[#9CA3AF]">
                    {tel.total_worker_seconds.toFixed(1)}s worker-sec
                  </div>
                </div>

                <div className={`p-3 ${INNER_CARD_SURFACE}`}>
                  <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
                    Mean Worker
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#F3F4F6]">
                    {(tel.mean_worker_ms / 1000).toFixed(2)}s
                  </div>
                  <div className="mt-1 font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                    {tel.mean_worker_ms.toFixed(1)} ms avg
                  </div>
                </div>

                <div className={`p-3 ${INNER_CARD_SURFACE}`}>
                  <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
                    Failures
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-300">
                    <CheckCircle2 className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span>{tel.failed}</span>
                  </div>
                  <div className="mt-1 font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                    /v1/runs {runsData.serve_ms.toFixed(2)} ms
                  </div>
                </div>
              </div>

              {/* FinOps & Well-Architected Unit Economics Strip */}
              <section
                aria-label="FinOps and Well-Architected Unit Economics"
                className={`p-3.5 ${INNER_CARD_SURFACE}`}
              >
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                    <Coins
                      className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>FinOps &amp; Well-Architected Unit Economics</span>
                  </div>
                  <span className="font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                    us-west-2 · EventBridge + SQS DLQ + CW Alarms
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {FINOPS_ECONOMICS.map((item) => (
                    <div
                      key={item.metric}
                      className="rounded-xl border border-white/[0.09] bg-[#12151A] px-3 py-2"
                    >
                      <div
                        className={`font-mono text-xs font-bold tabular-nums ${item.accentClass}`}
                      >
                        {item.metric}
                      </div>
                      <div className="mt-0.5 text-[10.5px] leading-snug text-[#9CA3AF]">
                        {item.detail}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* Architectural Flow Pills */}
              <div className={`p-3.5 ${INNER_CARD_SURFACE}`}>
                <div className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">
                  <Database
                    className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Serverless Monoid &amp; MVCC Architecture</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {ARCHITECTURE_STEPS.map((step, idx) => (
                    <div key={step} className="flex items-center gap-1.5">
                      <span className="rounded-full border border-white/[0.09] bg-[#12151A] px-2.5 py-1 font-mono text-[11px] text-[#F3F4F6]">
                        {step}
                      </span>
                      {idx < ARCHITECTURE_STEPS.length - 1 ? (
                        <ArrowRight
                          className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>

              {/* 5-Point Ground-Truth Calibration Table */}
              <div className={`overflow-hidden ${INNER_CARD_SURFACE}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.09] px-4 py-2.5">
                  <h3 className="font-heading text-xs font-semibold uppercase tracking-wider text-[#F3F4F6]">
                    5-Point Ground-Truth Calibration Validation
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                    <span className="rounded-full border border-white/[0.09] bg-[#12151A] px-2.5 py-0.5 text-amber-300">
                      {formatSceneBadgeLabel(runsData.meta.clearest_dry_scene, "Dry")}
                    </span>
                    <span className="rounded-full border border-white/[0.09] bg-[#12151A] px-2.5 py-0.5 text-[#F3F4F6]">
                      {formatSceneBadgeLabel(
                        runsData.meta.clearest_monsoon_scene,
                        "Monsoon",
                      )}
                    </span>
                  </div>
                </div>

                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Calibration verification table"
                  className="zt-scroll overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40"
                >
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/10 bg-[#12151A] text-[10px] uppercase tracking-wider text-[#9CA3AF]">
                      <tr>
                        <th className="px-4 py-2.5">Landmark</th>
                        <th className="px-3 py-2.5">Grid Cell</th>
                        <th className="px-3 py-2.5">Monsoon %</th>
                        <th className="px-3 py-2.5">Dry %</th>
                        <th className="px-3 py-2.5">Monsoon 95% Wilson CI</th>
                        <th className="px-4 py-2.5">2023–2026 Monsoon Trajectory</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.07]">
                      {calibrationEntries.map(([key, stats]) => {
                        const mFreq = stats.monsoon_freq ?? 0;
                        const dFreq = stats.dry_freq ?? 0;
                        const mCi = stats.monsoon_wilson_ci ?? [0, 0];
                        return (
                          <tr
                            key={key}
                            className="transition hover:bg-white/[0.04]"
                          >
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-[#F3F4F6]">
                                {formatCalibrationName(key)}
                              </div>
                              <div className="font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                                {stats.lat.toFixed(4)}, {stats.lon.toFixed(4)}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-[#F3F4F6]">
                              r{stats.row ?? "-"}, c{stats.col ?? "-"}
                            </td>
                            <td className="px-3 py-2.5 font-mono tabular-nums">
                              <span className="font-semibold text-[#F3F4F6]">
                                {formatPercent(mFreq)}
                              </span>
                              <span className="ml-1.5 text-[10px] text-[#9CA3AF]">
                                ({stats.monsoon_water_count ?? 0}/
                                {stats.monsoon_valid_count ?? 0})
                              </span>
                            </td>
                            <td className="px-3 py-2.5 font-mono tabular-nums">
                              <span className="font-semibold text-blue-300">
                                {formatPercent(dFreq)}
                              </span>
                              <span className="ml-1.5 text-[10px] text-[#9CA3AF]">
                                ({stats.dry_water_count ?? 0}/
                                {stats.dry_valid_count ?? 0})
                              </span>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-[#F3F4F6]">
                              {formatWilsonRange(mCi)}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex flex-wrap gap-1.5">
                                {YEAR_KEYS.map((yr) => {
                                  const yp = stats.yearly_monsoon?.[yr];
                                  return (
                                    <span
                                      key={yr}
                                      className="rounded border border-white/10 bg-[#12151A] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#9CA3AF]"
                                    >
                                      {yr}:{" "}
                                      <span className="text-[#F3F4F6]">
                                        {yp && yp.valid > 0
                                          ? `${Math.round(yp.freq * 100)}%`
                                          : "N/A"}
                                      </span>
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-[#9CA3AF]">
                <span>
                  Master COG: {runsData.meta.master_cog_key ?? "master_atlas.tif"}
                </span>
                <span>Completed: {runsData.meta.completed_at}</span>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
