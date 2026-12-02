/** Official CryptoQuant API connector (requires CRYPTOQUANT_API_KEY). */

import { Settings, SourceConfig, sanitizeSecret } from "../config.ts";
import { RawArticle } from "../database/models.ts";
import { normalizePublishedAt } from "../processing/normalize.ts";
import { BaseConnector, ConnectorResult, httpGetWithRetry } from "./base.ts";

export class CryptoQuantConnector implements BaseConnector {
  connectorType = "cryptoquant_api";

  private getKey(source: SourceConfig, settings: Settings): string {
    if (source.api_key_env) {
      const val = (process.env[source.api_key_env] ?? "").trim();
      if (val) return val;
    }
    return settings.cryptoquant_api_key.trim();
  }

  async fetch(source: SourceConfig, settings: Settings): Promise<ConnectorResult> {
    const started = Date.now();
    const apiKey = this.getKey(source, settings);
    if (!apiKey) {
      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "missing_credentials",
        articles: [],
        error: null,
        message: `Missing ${source.api_key_env ?? "CRYPTOQUANT_API_KEY"} in .env; skipping CryptoQuant.`,
        duration_ms: 0,
      };
    }

    if (!source.url) {
      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "error",
        articles: [],
        error: "Missing CryptoQuant endpoint URL in config/sources.yaml",
        message: "",
        duration_ms: 0,
      };
    }

    const opts = source.options ?? {};
    const params: Record<string, string | number | undefined> = {
      window: String(opts.window ?? "day"),
      limit: Math.min(Number(opts.limit ?? 5), source.max_articles),
      exchange: opts.exchange ? String(opts.exchange) : undefined,
    };

    try {
      const resp = await httpGetWithRetry(source.url, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        params,
        timeout_seconds: source.timeout_seconds,
        max_retries: source.max_retries,
        retry_backoff_seconds: source.retry_backoff_seconds,
        settings,
      });
      const payload = (await resp.json()) as {
        result?: { data?: Array<Record<string, unknown>> };
      };
      const rows = payload.result?.data ?? [];
      const articles: RawArticle[] = [];

      for (const row of rows.slice(0, source.max_articles)) {
        if (!row || typeof row !== "object") continue;
        const dateStr = String(row.date ?? row.datetime ?? "").trim();
        const metricParts = Object.entries(row)
          .filter(([k]) => k !== "date" && k !== "datetime")
          .map(([k, v]) => `${k}=${v}`);
        if (!dateStr || metricParts.length === 0) continue;

        const summary = `${source.name} on-chain datapoint (${dateStr}): ${metricParts.join(", ")}`;
        articles.push({
          source_id: source.id,
          source_name: source.name,
          source_type: this.connectorType,
          title: `${source.name} (${dateStr})`,
          url: `${source.url}#date=${dateStr}`,
          external_id: `${source.id}:${dateStr}`,
          summary,
          content: summary,
          author: null,
          published_at: normalizePublishedAt(dateStr),
          raw_metadata: { group: source.group, datapoint: row },
        });
      }

      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "ok",
        articles,
        error: null,
        message: `Fetched ${articles.length} on-chain datapoints`,
        duration_ms: Date.now() - started,
      };
    } catch (err) {
      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "error",
        articles: [],
        error: sanitizeSecret(String(err), settings),
        message: "",
        duration_ms: Date.now() - started,
      };
    }
  }
}
