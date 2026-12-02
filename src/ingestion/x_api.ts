/** Official X API v2 connector (authenticated, rate-limit compliant). */

import { Settings, SourceConfig, sanitizeSecret } from "../config.ts";
import { RawArticle } from "../database/models.ts";
import { cleanText, normalizePublishedAt } from "../processing/normalize.ts";
import {
  BaseConnector,
  ConnectorResult,
  httpGetWithRetry,
  isWithinLookback,
  sleep,
} from "./base.ts";

interface XUser {
  id: string;
  username?: string;
  name?: string;
}

interface XTweet {
  id?: string;
  text?: string;
  created_at?: string;
  author_id?: string;
  public_metrics?: Record<string, unknown>;
}

interface XResponsePayload {
  data?: XTweet[];
  includes?: { users?: XUser[] };
}

export class XApiConnector implements BaseConnector {
  connectorType = "x_api";

  private getToken(source: SourceConfig, settings: Settings): string {
    if (source.api_key_env) {
      const val = (process.env[source.api_key_env] ?? "").trim();
      if (val) return val;
    }
    return settings.x_bearer_token.trim();
  }

  private tweetToArticle(
    tweet: XTweet,
    usersById: Map<string, XUser>,
    source: SourceConfig
  ): RawArticle | null {
    const tweetId = String(tweet.id ?? "").trim();
    const text = cleanText(tweet.text);
    if (!tweetId || !text) return null;

    const publishedIso = normalizePublishedAt(tweet.created_at);
    if (!isWithinLookback(publishedIso, source.lookback_hours)) return null;

    const authorId = String(tweet.author_id ?? "");
    const user = usersById.get(authorId);
    const username = user?.username || authorId || "x_user";
    const url = `https://x.com/${username}/status/${tweetId}`;
    const headline = text.length <= 140 ? text : `${text.slice(0, 137).trimEnd()}...`;

    return {
      source_id: source.id,
      source_name: `${source.name} (@${username})`,
      source_type: this.connectorType,
      title: headline,
      url,
      external_id: tweetId,
      summary: text,
      content: text,
      author: `@${username}`,
      published_at: publishedIso,
      raw_metadata: {
        group: source.group,
        public_metrics: tweet.public_metrics ?? {},
        author_username: username,
      },
    };
  }

  async fetch(source: SourceConfig, settings: Settings): Promise<ConnectorResult> {
    const started = Date.now();
    const token = this.getToken(source, settings);
    if (!token) {
      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "missing_credentials",
        articles: [],
        error: null,
        message: `Missing ${source.api_key_env ?? "X_BEARER_TOKEN"} in .env; skipping X API source.`,
        duration_ms: 0,
      };
    }

    const baseUrl = (source.url || "https://api.x.com/2").replace(/\/+$/, "");
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    const opts = source.options ?? {};
    const listId = String(opts.list_id ?? "").trim();
    const usernames = Array.isArray(opts.usernames)
      ? opts.usernames.map((u) => String(u).replace(/^@/, "").trim()).filter(Boolean)
      : [];
    const searchQuery = String(opts.search_query ?? "").trim();

    const maxResults = Math.max(10, Math.min(source.max_articles, 100));
    const commonParams = {
      max_results: maxResults,
      "tweet.fields": "created_at,author_id,public_metrics,lang",
      expansions: "author_id",
      "user.fields": "username,name",
    };

    const articles: RawArticle[] = [];
    try {
      if (listId) {
        const resp = await httpGetWithRetry(`${baseUrl}/lists/${listId}/tweets`, {
          headers,
          params: commonParams,
          timeout_seconds: source.timeout_seconds,
          max_retries: source.max_retries,
          retry_backoff_seconds: source.retry_backoff_seconds,
          settings,
        });
        const payload = (await resp.json()) as XResponsePayload;
        const users = new Map((payload.includes?.users ?? []).map((u) => [u.id, u]));
        for (const t of payload.data ?? []) {
          const art = this.tweetToArticle(t, users, source);
          if (art) articles.push(art);
        }
      } else if (usernames.length > 0) {
        const perUser = Math.max(5, Math.min(20, Math.floor(maxResults / usernames.length)));
        for (let idx = 0; idx < usernames.length; idx++) {
          const username = usernames[idx];
          if (idx > 0 && source.min_interval_seconds > 0) {
            await sleep(source.min_interval_seconds * 1000);
          }
          const userResp = await httpGetWithRetry(`${baseUrl}/users/by/username/${username}`, {
            headers,
            timeout_seconds: source.timeout_seconds,
            max_retries: source.max_retries,
            retry_backoff_seconds: source.retry_backoff_seconds,
            settings,
          });
          const userData = (await userResp.json()) as { data?: { id?: string } };
          const uid = userData.data?.id;
          if (!uid) continue;

          const tweetsResp = await httpGetWithRetry(`${baseUrl}/users/${uid}/tweets`, {
            headers,
            params: {
              max_results: perUser,
              exclude: "retweets,replies",
              "tweet.fields": "created_at,author_id,public_metrics,lang",
            },
            timeout_seconds: source.timeout_seconds,
            max_retries: source.max_retries,
            retry_backoff_seconds: source.retry_backoff_seconds,
            settings,
          });
          const payload = (await tweetsResp.json()) as XResponsePayload;
          const users = new Map<string, XUser>([[uid, { id: uid, username }]]);
          for (const t of payload.data ?? []) {
            const art = this.tweetToArticle(t, users, source);
            if (art) articles.push(art);
          }
        }
      } else if (searchQuery) {
        const resp = await httpGetWithRetry(`${baseUrl}/tweets/search/recent`, {
          headers,
          params: { ...commonParams, query: searchQuery },
          timeout_seconds: source.timeout_seconds,
          max_retries: source.max_retries,
          retry_backoff_seconds: source.retry_backoff_seconds,
          settings,
        });
        const payload = (await resp.json()) as XResponsePayload;
        const users = new Map((payload.includes?.users ?? []).map((u) => [u.id, u]));
        for (const t of payload.data ?? []) {
          const art = this.tweetToArticle(t, users, source);
          if (art) articles.push(art);
        }
      } else {
        return {
          source_id: source.id,
          source_name: source.name,
          connector: this.connectorType,
          status: "error",
          articles: [],
          error: "Configure list_id, usernames, or search_query under options in config/sources.yaml",
          message: "",
          duration_ms: Date.now() - started,
        };
      }

      const sliced = articles.slice(0, source.max_articles);
      return {
        source_id: source.id,
        source_name: source.name,
        connector: this.connectorType,
        status: "ok",
        articles: sliced,
        error: null,
        message: `Fetched ${sliced.length} posts via official X API v2`,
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
