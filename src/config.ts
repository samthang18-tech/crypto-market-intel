/** Application configuration loaded from .env and config/sources.yaml. */

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { load as loadYaml } from "js-yaml";

export const BASE_DIR = process.cwd();
export const DEFAULT_SOURCES_PATH = path.join(BASE_DIR, "config", "sources.yaml");
export const DEFAULT_REPORTS_DIR = path.join(BASE_DIR, "reports");
export const DEFAULT_DATA_DIR = path.join(BASE_DIR, "data");

export interface SourceConfig {
  id: string;
  name: string;
  group: string;
  connector: string;
  enabled: boolean;
  url: string;
  api_key_env: string | null;
  max_articles: number;
  timeout_seconds: number;
  lookback_hours: number;
  max_retries: number;
  retry_backoff_seconds: number;
  min_interval_seconds: number;
  priority_assets: string[];
  options: Record<string, unknown>;
  notes: string;
}

export function hasRequiredCredential(source: SourceConfig): boolean {
  if (!source.api_key_env) return true;
  return Boolean((process.env[source.api_key_env] ?? "").trim());
}

export interface Settings {
  gemini_api_key: string;
  gemini_model: string;
  x_bearer_token: string;
  cryptoquant_api_key: string;
  app_host: string;
  app_port: number;
  database_url: string;
  nlp_engine: string;
  nlp_model: string;
  classifier_webhook_url: string;
  classifier_webhook_token: string;
  max_articles_per_source: number;
  max_articles_to_gemini: number;
  request_timeout_seconds: number;
  spam_score_threshold: number;
  min_relevance_score: number;
  max_retries: number;
  sources_config_path: string;
  reports_dir: string;
}

function envInt(name: string, fallback: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envFloat(name: string, fallback: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadSettings(envFile?: string): Settings {
  const targetEnv = envFile ?? path.join(BASE_DIR, ".env");
  if (fs.existsSync(targetEnv)) {
    dotenv.config({ path: targetEnv, override: false });
  }

  const rawModel = (process.env.GEMINI_MODEL ?? "").trim();
  const geminiModel = rawModel || "gemini-4-hydrogen";

  return {
    gemini_api_key: (process.env.GEMINI_API_KEY ?? "").trim(),
    gemini_model: geminiModel,
    x_bearer_token: (process.env.X_BEARER_TOKEN ?? "").trim(),
    cryptoquant_api_key: (process.env.CRYPTOQUANT_API_KEY ?? "").trim(),
    app_host: (process.env.APP_HOST ?? "0.0.0.0").trim() || "0.0.0.0",
    app_port: envInt("APP_PORT", 3000),
    database_url:
      (process.env.DATABASE_URL ?? "memory://crypto_intel").trim() || "memory://crypto_intel",
    nlp_engine: (process.env.NLP_ENGINE ?? "lightweight").trim().toLowerCase() || "lightweight",
    nlp_model: (process.env.NLP_MODEL ?? "").trim(),
    classifier_webhook_url: (process.env.CLASSIFIER_WEBHOOK_URL ?? "").trim(),
    classifier_webhook_token: (process.env.CLASSIFIER_WEBHOOK_TOKEN ?? "").trim(),
    max_articles_per_source: Math.max(1, Math.min(200, envInt("MAX_ARTICLES_PER_SOURCE", 50))),
    max_articles_to_gemini: Math.max(1, Math.min(100, envInt("MAX_ARTICLES_TO_GEMINI", 30))),
    request_timeout_seconds: Math.max(3, Math.min(120, envInt("REQUEST_TIMEOUT_SECONDS", 20))),
    spam_score_threshold: Math.max(0, Math.min(1, envFloat("SPAM_SCORE_THRESHOLD", 0.7))),
    min_relevance_score: Math.max(0, Math.min(1, envFloat("MIN_RELEVANCE_SCORE", 0.1))),
    max_retries: Math.max(0, Math.min(5, envInt("MAX_RETRIES", 2))),
    sources_config_path: DEFAULT_SOURCES_PATH,
    reports_dir: DEFAULT_REPORTS_DIR,
  };
}

export function resolveGeminiApiKey(settings?: Settings): string {
  const envPath = path.join(BASE_DIR, ".env");
  if (!process.env.GEMINI_API_KEY && fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    settings?.gemini_api_key ||
    ""
  ).trim();
}

export function maskedSettingsSummary(settings: Settings): Record<string, string | number> {
  const status = (secret: string): string =>
    secret.trim() ? "Configured (hidden)" : "Not set";

  return {
    gemini_api_key: status(settings.gemini_api_key),
    gemini_model: settings.gemini_model,
    x_bearer_token: status(settings.x_bearer_token),
    cryptoquant_api_key: status(settings.cryptoquant_api_key),
    app_host: settings.app_host,
    app_port: settings.app_port,
    database_url: settings.database_url,
    nlp_engine: settings.nlp_engine,
    nlp_model: settings.nlp_model || "(engine default)",
    classifier_webhook_url: settings.classifier_webhook_url || "(not set)",
    classifier_webhook_token: status(settings.classifier_webhook_token),
    max_articles_per_source: settings.max_articles_per_source,
    max_articles_to_gemini: settings.max_articles_to_gemini,
    request_timeout_seconds: settings.request_timeout_seconds,
    spam_score_threshold: settings.spam_score_threshold,
    min_relevance_score: settings.min_relevance_score,
    max_retries: settings.max_retries,
  };
}

interface RawYamlConfig {
  defaults?: Record<string, unknown>;
  sources?: Array<Record<string, unknown>>;
}

export function loadSourcesConfig(settings?: Settings, filePath?: string): SourceConfig[] {
  const cfgPath = filePath ?? settings?.sources_config_path ?? DEFAULT_SOURCES_PATH;
  if (!fs.existsSync(cfgPath)) {
    return [];
  }

  const rawText = fs.readFileSync(cfgPath, "utf-8");
  const parsed = (loadYaml(rawText) as RawYamlConfig | null) ?? {};
  const defaults = parsed.defaults ?? {};
  const rawSources = Array.isArray(parsed.sources) ? parsed.sources : [];

  return rawSources.map((item) => {
    const merged: Record<string, unknown> = { ...defaults, ...item };
    const defaultMax = settings ? settings.max_articles_per_source : 30;
    const rawMax = Number(merged.max_articles ?? defaultMax);
    const maxArticles = settings
      ? Math.max(1, Math.min(rawMax, settings.max_articles_per_source))
      : Math.max(1, Math.min(rawMax, 200));

    return {
      id: String(merged.id ?? ""),
      name: String(merged.name ?? merged.id ?? ""),
      group: String(merged.group ?? "news"),
      connector: String(merged.connector ?? "unsupported"),
      enabled: merged.enabled !== undefined ? Boolean(merged.enabled) : true,
      url: String(merged.url ?? ""),
      api_key_env: merged.api_key_env ? String(merged.api_key_env) : null,
      max_articles: maxArticles,
      timeout_seconds: Number(merged.timeout_seconds ?? settings?.request_timeout_seconds ?? 20),
      lookback_hours: Number(merged.lookback_hours ?? 72),
      max_retries: Number(merged.max_retries ?? settings?.max_retries ?? 2),
      retry_backoff_seconds: Number(merged.retry_backoff_seconds ?? 1.5),
      min_interval_seconds: Number(merged.min_interval_seconds ?? 0.5),
      priority_assets: Array.isArray(merged.priority_assets)
        ? merged.priority_assets.map(String)
        : [],
      options:
        merged.options && typeof merged.options === "object"
          ? (merged.options as Record<string, unknown>)
          : {},
      notes: String(merged.notes ?? ""),
    };
  });
}

export function sanitizeSecret(text: string, settings?: Settings): string {
  let cleaned = text;
  const secrets: string[] = [];
  if (settings) {
    secrets.push(
      settings.gemini_api_key,
      settings.x_bearer_token,
      settings.cryptoquant_api_key,
      settings.classifier_webhook_token
    );
  }
  for (const key of [
    "GEMINI_API_KEY",
    "X_BEARER_TOKEN",
    "CRYPTOQUANT_API_KEY",
    "CLASSIFIER_WEBHOOK_TOKEN",
  ]) {
    const val = (process.env[key] ?? "").trim();
    if (val) secrets.push(val);
  }

  for (const sec of secrets) {
    if (sec && sec.length >= 6) {
      cleaned = cleaned.split(sec).join("***REDACTED***");
    }
  }
  return cleaned;
}
