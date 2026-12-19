import type {
  AtlasResponse,
  ExplainLanguage,
  ExplainResponse,
  OutOfBoundsBody,
  QueryResponse,
  RunsResponse,
} from "../types/atlas";

export const DEFAULT_API_BASE_URL =
  "https://d7ookb0yx6.execute-api.us-west-2.amazonaws.com";

export function getApiBaseUrl(): string {
  const raw = import.meta.env?.VITE_API_BASE_URL;
  const trimmed = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  return trimmed || DEFAULT_API_BASE_URL;
}

export class AtlasApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AtlasApiError";
    this.status = status;
    this.code = code;
  }
}

export class OutOfBoundsError extends AtlasApiError {
  readonly bounds?: OutOfBoundsBody["bounds"];

  constructor(message: string, bounds?: OutOfBoundsBody["bounds"]) {
    super(400, "OUT_OF_BOUNDS", message);
    this.name = "OutOfBoundsError";
    this.bounds = bounds;
  }
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      if (!response.ok) {
        throw new AtlasApiError(
          response.status,
          "HTTP_ERROR",
          `HTTP ${response.status}: ${text.slice(0, 180)}`,
        );
      }
      throw new AtlasApiError(
        response.status,
        "INVALID_JSON",
        "API returned malformed JSON payload.",
      );
    }
  }

  if (!response.ok) {
    const errObj = (parsed && typeof parsed === "object" ? parsed : {}) as Partial<OutOfBoundsBody>;
    const code = typeof errObj.error === "string" ? errObj.error : "HTTP_ERROR";
    const msg =
      typeof errObj.message === "string"
        ? errObj.message
        : `Request failed with status ${response.status}`;

    if (response.status === 400 && code === "OUT_OF_BOUNDS") {
      throw new OutOfBoundsError(msg, errObj.bounds);
    }
    throw new AtlasApiError(response.status, code, msg);
  }

  return parsed as T;
}

export async function fetchAtlas(
  city = "bengaluru",
  signal?: AbortSignal,
): Promise<AtlasResponse> {
  const url = `${getApiBaseUrl()}/v1/atlas?city=${encodeURIComponent(city)}`;
  const res = await fetch(url, { method: "GET", signal });
  return parseJsonOrThrow<AtlasResponse>(res);
}

export async function queryPixel(
  lat: number,
  lon: number,
  city = "bengaluru",
  signal?: AbortSignal,
): Promise<QueryResponse> {
  const qs = new URLSearchParams({
    lat: lat.toFixed(6),
    lon: lon.toFixed(6),
    city,
  });
  const url = `${getApiBaseUrl()}/v1/query?${qs.toString()}`;
  const res = await fetch(url, { method: "GET", signal });
  return parseJsonOrThrow<QueryResponse>(res);
}

export async function fetchRuns(
  city = "bengaluru",
  signal?: AbortSignal,
): Promise<RunsResponse> {
  const url = `${getApiBaseUrl()}/v1/runs?city=${encodeURIComponent(city)}`;
  const res = await fetch(url, { method: "GET", signal });
  return parseJsonOrThrow<RunsResponse>(res);
}

export interface ExplainPixelParams {
  lat: number;
  lon: number;
  city?: string;
  lang?: ExplainLanguage;
  include_audio?: boolean;
  signal?: AbortSignal;
}

export async function explainPixel({
  lat,
  lon,
  city = "bengaluru",
  lang = "en",
  include_audio = true,
  signal,
}: ExplainPixelParams): Promise<ExplainResponse> {
  const url = `${getApiBaseUrl()}/v1/explain`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lat,
      lon,
      city,
      lang,
      include_audio,
    }),
    signal,
  });
  return parseJsonOrThrow<ExplainResponse>(res);
}
