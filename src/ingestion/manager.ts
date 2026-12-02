/** Connector registry and isolated multi-source ingestion manager. */

import { Settings, SourceConfig, sanitizeSecret } from "../config.ts";
import { RawArticle } from "../database/models.ts";
import { BaseConnector, ConnectorResult, sleep } from "./base.ts";
import { CryptoQuantConnector } from "./cryptoquant.ts";
import { RssConnector } from "./rss.ts";
import { XApiConnector } from "./x_api.ts";

class UnsupportedConnector implements BaseConnector {
  connectorType = "unsupported";

  async fetch(source: SourceConfig): Promise<ConnectorResult> {
    return {
      source_id: source.id,
      source_name: source.name,
      connector: source.connector,
      status: "unsupported",
      articles: [],
      error: null,
      message:
        source.notes ||
        "Connector not supported without an official RSS feed or authenticated API.",
      duration_ms: 0,
    };
  }
}

export class IngestionManager {
  private connectors: Record<string, BaseConnector>;

  constructor(connectors?: Record<string, BaseConnector>) {
    this.connectors = connectors ?? {
      rss: new RssConnector(),
      x_api: new XApiConnector(),
      cryptoquant_api: new CryptoQuantConnector(),
      unsupported: new UnsupportedConnector(),
    };
  }

  async fetchAll(
    sources: SourceConfig[],
    settings: Settings,
    opts?: {
      source_filter?: Set<string> | null;
      progress_cb?: (step: string, detail: string, level?: string) => void;
    }
  ): Promise<{ articles: RawArticle[]; results: ConnectorResult[] }> {
    const allArticles: RawArticle[] = [];
    const results: ConnectorResult[] = [];
    const sourceFilter = opts?.source_filter;
    const progressCb = opts?.progress_cb;

    for (let idx = 0; idx < sources.length; idx++) {
      const source = sources[idx];
      if (sourceFilter && !sourceFilter.has(source.id)) {
        continue;
      }

      if (!source.enabled) {
        results.push({
          source_id: source.id,
          source_name: source.name,
          connector: source.connector,
          status: "disabled",
          articles: [],
          error: null,
          message: "Disabled in config/sources.yaml",
          duration_ms: 0,
        });
        continue;
      }

      const connector = this.connectors[source.connector];
      if (!connector) {
        const res: ConnectorResult = {
          source_id: source.id,
          source_name: source.name,
          connector: source.connector,
          status: "unsupported",
          articles: [],
          error: null,
          message: `Unknown connector type '${source.connector}' (not implemented).`,
          duration_ms: 0,
        };
        results.push(res);
        progressCb?.("ingest", `${source.name}: unsupported connector '${source.connector}'`, "warning");
        continue;
      }

      progressCb?.("ingest", `Đang thu thập từ ${source.name} (${source.connector})...`, "info");

      let res: ConnectorResult;
      try {
        res = await connector.fetch(source, settings);
      } catch (err) {
        res = {
          source_id: source.id,
          source_name: source.name,
          connector: source.connector,
          status: "error",
          articles: [],
          error: sanitizeSecret(String(err), settings),
          message: "",
          duration_ms: 0,
        };
      }

      results.push(res);
      if (res.status === "ok") {
        allArticles.push(...res.articles);
        progressCb?.(
          "ingest",
          `${source.name}: thu thập ${res.articles.length} bài (${res.duration_ms}ms)`,
          "info"
        );
      } else {
        const level = res.status === "error" ? "error" : "warning";
        const detail = res.error || res.message || res.status;
        progressCb?.("ingest", `${source.name}: [${res.status}] ${detail}`, level);
      }

      if (idx + 1 < sources.length && source.min_interval_seconds > 0) {
        await sleep(Math.min(source.min_interval_seconds, 1.0) * 1000);
      }
    }

    return { articles: allArticles, results };
  }
}
