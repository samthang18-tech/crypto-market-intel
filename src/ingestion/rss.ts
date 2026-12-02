/** RSS / Atom feed connector using fetch + fast-xml-parser. */

import { XMLParser } from "fast-xml-parser";
import { Settings, SourceConfig, sanitizeSecret } from "../config.ts";
import { RawArticle } from "../database/models.ts";
import { cleanText, normalizePublishedAt } from "../processing/normalize.ts";
import { BaseConnector, ConnectorResult, httpGetWithRetry, isWithinLookback } from "./base.ts";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function extractText(val: unknown): string {
  if (typeof val === "string") return val;
  if (typeof val === "number") return String(val);
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if (typeof obj["#text"] === "string") return obj["#text"];
    if (typeof obj["@_href"] === "string") return obj["@_href"];
  }
  return "";
}

function extractLink(entry: Record<string, unknown>): string | null {
  const linkVal = entry.link;
  if (typeof linkVal === "string" && linkVal.trim()) return linkVal.trim();
  if (Array.isArray(linkVal)) {
    const alt = linkVal.find(
      (l) => l && typeof l === "object" && (l as Record<string, unknown>)["@_rel"] === "alternate"
    );
    const picked = alt ?? linkVal[0];
    const href = extractText(picked).trim();
    return href || null;
  }
  if (linkVal && typeof linkVal === "object") {
    const href = extractText(linkVal).trim();
    return href || null;
  }
  return null;
}

export function parseRssContent(xmlText: string, source: SourceConfig): RawArticle[] {
  const parsed = xmlParser.parse(xmlText) as Record<string, unknown>;
  let entries: Array<Record<string, unknown>> = [];

  if (parsed.rss && typeof parsed.rss === "object") {
    const channel = (parsed.rss as Record<string, unknown>).channel as
      | Record<string, unknown>
      | undefined;
    entries = asArray(channel?.item as Record<string, unknown> | Array<Record<string, unknown>>);
  } else if (parsed.feed && typeof parsed.feed === "object") {
    const feed = parsed.feed as Record<string, unknown>;
    entries = asArray(feed.entry as Record<string, unknown> | Array<Record<string, unknown>>);
  } else if (parsed["rdf:RDF"] && typeof parsed["rdf:RDF"] === "object") {
    const rdf = parsed["rdf:RDF"] as Record<string, unknown>;
    entries = asArray(rdf.item as Record<string, unknown> | Array<Record<string, unknown>>);
  }

  const articles: RawArticle[] = [];
  for (const entry of entries) {
    const title = cleanText(extractText(entry.title));
    if (!title) continue;

    const rawPub =
      extractText(entry.pubDate) ||
      extractText(entry.published) ||
      extractText(entry.updated) ||
      extractText(entry["dc:date"]);
    const publishedIso = normalizePublishedAt(rawPub);
    if (!isWithinLookback(publishedIso, source.lookback_hours)) {
      continue;
    }

    const link = extractLink(entry);
    const externalId =
      (extractText(entry.guid) || extractText(entry.id)).trim() || null;

    const summary = cleanText(
      extractText(entry.description) || extractText(entry.summary)
    );
    const fullContent =
      cleanText(extractText(entry["content:encoded"]) || extractText(entry.content)) || summary;

    const authorObj = entry.author ?? entry["dc:creator"];
    let authorRaw = extractText(authorObj);
    if (!authorRaw && authorObj && typeof authorObj === "object") {
      authorRaw = extractText((authorObj as Record<string, unknown>).name);
    }
    const author = cleanText(authorRaw) || null;

    const tags = asArray(entry.category)
      .map((c) => {
        if (typeof c === "string") return c;
        if (c && typeof c === "object") {
          const obj = c as Record<string, unknown>;
          return String(obj["@_term"] ?? obj["#text"] ?? "");
        }
        return "";
      })
      .filter(Boolean)
      .slice(0, 10);

    articles.push({
      source_id: source.id,
      source_name: source.name,
      source_type: source.connector,
      title,
      url: link,
      external_id: externalId,
      summary: summary.slice(0, 1200),
      content: fullContent.slice(0, 4000),
      author,
      published_at: publishedIso,
      raw_metadata: {
        group: source.group,
        tags,
        priority_assets: source.priority_assets,
      },
    });

    if (articles.length >= source.max_articles) {
      break;
    }
  }

  return articles;
}

export class RssConnector implements BaseConnector {
  connectorType = "rss";

  async fetch(source: SourceConfig, settings: Settings): Promise<ConnectorResult> {
    const started = Date.now();
    if (!source.url) {
      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "error",
        articles: [],
        error: "Missing RSS feed URL in config/sources.yaml",
        message: "",
        duration_ms: 0,
      };
    }

    try {
      const resp = await httpGetWithRetry(source.url, {
        headers: {
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
        },
        timeout_seconds: source.timeout_seconds,
        max_retries: source.max_retries,
        retry_backoff_seconds: source.retry_backoff_seconds,
        settings,
      });
      const text = await resp.text();
      const articles = parseRssContent(text, source);
      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "ok",
        articles,
        error: null,
        message: `Fetched ${articles.length} items within ${source.lookback_hours}h window`,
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
