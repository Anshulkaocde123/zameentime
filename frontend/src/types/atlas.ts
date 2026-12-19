export type ConfidenceTier = "HIGH" | "MODERATE" | "LOW" | "INSUFFICIENT_DATA";

export type RiskClass =
  | "PERMANENT_WATER"
  | "HIGH_SEASONAL_EXPANSION"
  | "MODERATE_SEASONAL_WATER"
  | "LOW_SIGNAL_DRY"
  | "INSUFFICIENT_DATA";

export type ViewMode = "heatmap" | "swipe";

export type PersonaMode = "homebuyer" | "civic";

export type WinterVerdictTone =
  | "red"
  | "amber"
  | "blue-amber"
  | "green"
  | "slate";

export interface WinterDecisionVerdict {
  riskClass: RiskClass;
  tone: WinterVerdictTone;
  badgeLabel: string;
  headlineCopy: string;
  cardClass: string;
  badgeClass: string;
  dotClass: string;
}

export interface BengaluruLocality {
  name: string;
  category: "Lake" | "Tech Corridor" | "Neighborhood";
  lat: number;
  lon: number;
  keywords?: string[];
}

export type OverlayLayerKey =
  | "seasonal_expansion"
  | "permanent_water"
  | "insufficient_data";

export type LngLatTuple = [number, number];

export interface OverlayCorners {
  top_left: LngLatTuple;
  top_right: LngLatTuple;
  bottom_right: LngLatTuple;
  bottom_left: LngLatTuple;
}

export interface OverlayUrls {
  seasonal_expansion: string;
  permanent_water: string;
  insufficient_data: string;
  rgb_dry_best: string;
  rgb_monsoon_best: string;
}

export interface Hotspot {
  id: string;
  area_hectares: number;
  centroid_lat: number;
  centroid_lon: number;
  mean_dry_freq: number;
  mean_monsoon_freq: number;
  mean_seasonal_delta: number;
  mean_valid_passes: number;
  wilson_ci_low: number;
  wilson_ci_high: number;
}

export interface YearlyMonsoonPoint {
  water: number;
  valid: number;
  freq: number;
}

export interface CalibrationPointStats {
  lat: number;
  lon: number;
  row?: number;
  col?: number;
  monsoon_water_count?: number;
  monsoon_valid_count?: number;
  monsoon_freq?: number;
  monsoon_wilson_ci?: [number, number];
  dry_water_count?: number;
  dry_valid_count?: number;
  dry_freq?: number;
  dry_wilson_ci?: [number, number];
  seasonal_delta?: number;
  yearly_monsoon?: Record<string, YearlyMonsoonPoint>;
}

export type CalibrationPointInput = [number, number] | CalibrationPointStats;

export interface SceneMetadata {
  scene_id: string;
  year: number;
  season: "dry" | "monsoon" | string;
  clear_fraction: number;
  visual_href: string;
}

export interface RunSummary {
  run_id: string;
  city: string;
  generated_at: string;
  planned: number;
  processed: number;
  skipped_cloudy: number;
  failed: number;
  bands_saved_by_scl_pushdown: number;
  archive_gb_scanned: number;
  total_worker_seconds: number;
  mean_worker_ms: number;
  clearest_dry_scene?: SceneMetadata | null;
  clearest_monsoon_scene?: SceneMetadata | null;
  master_cog_key?: string;
  overlay_keys?: Record<string, string>;
  overlay_corners?: OverlayCorners;
  hotspots_key?: string;
  hotspots_count?: number;
  calibration_validation?: Record<string, CalibrationPointStats>;
}

export interface AtlasResponse {
  city: string;
  active_run_id: string;
  updated_at: string;
  serve_ms: number;
  overlay_expires_in: number;
  overlay_corners: OverlayCorners;
  overlay_urls: OverlayUrls;
  hotspots: Hotspot[];
  calibration_points: Record<string, CalibrationPointInput>;
  summary: RunSummary;
}

export interface NearestHotspot {
  id: string;
  area_hectares: number;
  centroid_lat: number;
  centroid_lon: number;
  distance_km: number;
  mean_seasonal_delta: number;
  mean_monsoon_freq: number;
  mean_dry_freq: number;
}

export interface QueryTelemetry {
  total_ms: number;
  cog_read_ms: number;
  mvcc_cache_hit: boolean;
  active_run_id: string;
  pixel_row: number;
  pixel_col: number;
}

export interface QueryResponse {
  city?: string;
  lat: number;
  lon: number;
  pixel_lat: number;
  pixel_lon: number;
  monsoon_water_count: number;
  monsoon_valid_count: number;
  monsoon_freq: number;
  monsoon_wilson_ci: [number, number];
  dry_water_count: number;
  dry_valid_count: number;
  dry_freq: number;
  dry_wilson_ci: [number, number];
  seasonal_delta: number;
  neighborhood_60m_mean_monsoon_freq: number;
  yearly_monsoon: Record<string, YearlyMonsoonPoint>;
  confidence_tier: ConfidenceTier;
  risk_class: RiskClass;
  nearest_hotspot: NearestHotspot | null;
  telemetry: QueryTelemetry;
}

export interface OutOfBoundsBody {
  error: "OUT_OF_BOUNDS" | string;
  message?: string;
  bounds?: {
    min_lon: number;
    min_lat: number;
    max_lon: number;
    max_lat: number;
  };
}

export interface RunPipelineTelemetry {
  planned: number;
  processed: number;
  skipped_cloudy: number;
  failed: number;
  bands_saved_by_scl_pushdown: number;
  archive_gb_scanned: number;
  total_worker_seconds: number;
  mean_worker_ms: number;
  concurrency: number;
}

export interface RunMeta {
  completed_at: string;
  clearest_dry_scene?: SceneMetadata | null;
  clearest_monsoon_scene?: SceneMetadata | null;
  calibration_validation?: Record<string, CalibrationPointStats>;
  master_cog_key?: string;
  [key: string]: unknown;
}

export interface RunsResponse {
  city?: string;
  active_run_id: string;
  run_id: string;
  serve_ms: number;
  telemetry: RunPipelineTelemetry;
  meta: RunMeta;
}

export interface CalibrationPreset {
  key: string;
  label: string;
  subtitle: string;
  lat: number;
  lon: number;
}

export type ExplainLanguage = "en" | "hi";

export interface ExplainBrief {
  headline: string;
  summary: string;
  key_drivers: string[];
  recommendation: string;
  spoken_script: string;
}

export interface ExplainVoice {
  id: string;
  engine: string;
  language_code: string;
}

export interface ExplainTelemetry {
  total_ms: number;
  bedrock_ms: number;
  polly_ms: number;
  cache_hit: boolean;
  model_id: string;
}

export interface ExplainResponse {
  city: string;
  active_run_id: string;
  lang: ExplainLanguage;
  lat: number;
  lon: number;
  pixel_row: number;
  pixel_col: number;
  risk_class: RiskClass;
  confidence_tier: ConfidenceTier;
  brief: ExplainBrief;
  audio_url: string | null;
  audio_expires_in: number;
  voice: ExplainVoice;
  telemetry: ExplainTelemetry;
}
