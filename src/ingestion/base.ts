/** Base connector interface, result models, and HTTP retry/rate-limit utilities. */

import { Settings, SourceConfig, sanitizeSecret } from "../config.ts";
import { RawArticle, SourceResultSummary } from "../database/models.ts";

export const USER_AGENT =
  "LocalCryptoMarketIntel/1.0 (+https://localhost; polite-manual-fetch)";

export interface ConnectorResult {
  source_id: string;
  source_name: string;
  connector: string;
  status: "ok" | "error" | "disabled" | "missing_credentials" | "unsupported";
  articles: RawArticle[];
  error: string | null;
  message: string;
  duration_ms: number;
}

export function connectorResultToSummary(res: ConnectorResult): SourceResultSummary {
  return {
    source_id: res.source_id,
    source_name: res.source_name,
    connector: res.connector,
    status: res.status,
    fetched_count: res.articles.length,
    error: res.error,
    message: res.message,
    duration_ms: res.duration_ms,
  };
}

export interface BaseConnector {
  connectorType: string;
  fetch(source: SourceConfig, settings: Settings): Promise<ConnectorResult>;
}

export function isWithinLookback(publishedIso: string | null, lookbackHours: number): boolean {
  if (!publishedIso) return true;
  const ts = Date.parse(publishedIso);
  if (Number.isNaN(ts)) return true;
  const cutoff = Date.now() - lookbackHours * 3600 * 1000;
  return ts >= cutoff;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function httpGetWithRetry(
  url: string,
  opts?: {
    headers?: Record<string, string>;
    params?: Record<string, string | number | undefined>;
    timeout_seconds?: number;
    max_retries?: number;
    retry_backoff_seconds?: number;
    settings?: Settings;
  }
): Promise<Response> {
  const timeoutMs = (opts?.timeout_seconds ?? 20) * 1000;
  const maxRetries = opts?.max_retries ?? 2;
  const backoffSeconds = opts?.retry_backoff_seconds ?? 1.5;

  const targetUrl = new URL(url);
  if (opts?.params) {
    for (const [k, v] of Object.entries(opts.params)) {
      if (v !== undefined && v !== null) {
        targetUrl.searchParams.set(k, String(v));
      }
    }
  }

  const reqHeaders: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "*/*",
    ...(opts?.headers ?? {}),
  };

  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(targetUrl.toString(), {
        method: "GET",
        headers: reqHeaders,
        redirect: "follow",
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (
        (resp.status === 429 || resp.status >= 500) &&
        attempt < maxRetries
      ) {
        const retryAfter = resp.headers.get("retry-after");
        let delaySec = backoffSeconds * 2 ** attempt;
        if (retryAfter && /^\d+$/.test(retryAfter)) {
          delaySec = Math.min(Number(retryAfter), 15);
        }
        await sleep(delaySec * 1000);
        continue;
      }

      if (!resp.ok) {
        const errMsg = `HTTP ${resp.status} ${resp.statusText} for ${targetUrl.hostname}`;
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          throw new Error(sanitizeSecret(errMsg, opts?.settings));
        }
        throw new Error(sanitizeSecret(errMsg, opts?.settings));
      }

      return resp;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      const msg = String(err);
      if (/HTTP 40[0134]/.test(msg)) {
        throw new Error(sanitizeSecret(msg, opts?.settings));
      }
      if (attempt < maxRetries) {
        await sleep(backoffSeconds * 2 ** attempt * 1000);
        continue;
      }
      throw new Error(sanitizeSecret(msg, opts?.settings));
    }
  }

  throw new Error(sanitizeSecret(String(lastErr ?? "Request failed"), opts?.settings));
}
