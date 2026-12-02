/** Pluggable NLP preprocessing & classification adapter (lightweight, webhook, disabled). */

import { Settings, sanitizeSecret } from "../config.ts";
import { ArticleRecord, ClassificationRecord } from "../database/models.ts";
import { utcNowIso } from "../database/repository.ts";
import { computeRelevanceScore, computeSpamScore, detectAssets } from "./filters.ts";

export const VALID_CATEGORIES = [
  "Macro",
  "On-chain",
  "Regulation",
  "Market/ETF/Flows",
  "Derivatives",
  "Technology",
  "Security",
  "Rumor",
  "Other",
] as const;

const CATEGORY_RULES: Array<[string, RegExp]> = [
  [
    "Macro",
    /\b(fed|fomc|federal reserve|powell|cpi|pce|inflation|interest rate|rate cut|rate hike|treasury|bond yield|dxy|dollar index|liquidity|recession|gdp|payroll|nfp|ecb|boj|tariff|central bank|lãi suất|lạm phát|vĩ mô|thanh khoản)\b/gi,
  ],
  [
    "Regulation",
    /\b(sec|cftc|doj|fincen|mica|regulation|regulatory|lawsuit|subpoena|enforcement|congress|senate|bill|license|ban|tax|compliance|sanction|stablecoin bill|pháp lý|quy định|cấm)\b/gi,
  ],
  [
    "Market/ETF/Flows",
    /\b(etf|spot bitcoin|spot ether|blackrock|ibit|fidelity|fbtc|grayscale|gbtc|inflow|outflow|institutional|treasury reserve|microstrategy|strategy|fund flow|aum|netflow|stablecoin mint|dòng vốn|dòng tiền|quỹ etf)\b/gi,
  ],
  [
    "On-chain",
    /\b(on-chain|onchain|whale|exchange reserve|exchange inflow|exchange outflow|miner|hashrate|active addresses|tvl|staking|validator|utxo|mvrv|sopr|nupl|wallet transfer|cryptoquant|glassnode)\b/gi,
  ],
  [
    "Derivatives",
    /\b(futures|perpetual|perp|funding rate|open interest|liquidation|short squeeze|long squeeze|options|expiry|max pain|implied volatility|cme|deribit|basis trade|phái sinh|thanh lý)\b/gi,
  ],
  [
    "Security",
    /\b(hack|hacked|exploit|breach|drained|vulnerability|rug pull|phishing|ransomware|stolen|security incident|bridge attack|lỗ hổng|tấn công mạng|bị hack)\b/gi,
  ],
  [
    "Technology",
    /\b(upgrade|hard fork|eip-\d+|bip-\d+|pectra|dencun|layer[- ]?2|rollup|zk[- ]?rollup|mainnet|testnet|protocol|node|client|scaling|consensus|nâng cấp|công nghệ)\b/gi,
  ],
  [
    "Rumor",
    /\b(rumor|rumour|unconfirmed|allegedly|speculation|leaked|sources say|reportedly|whisper|tin đồn|chưa xác nhận|rò rỉ)\b/gi,
  ],
];

const POSITIVE_TERMS =
  /\b(surge|rally|inflow|approval|approved|adoption|record high|all-time high|breakout|rate cut|dovish|easing|accumulation|bullish|launch|partnership|growth|expansion|upgrade|support|tăng mạnh|dòng vốn vào|phê duyệt|tích cực|nới lỏng)\b/gi;

const NEGATIVE_TERMS =
  /\b(plunge|crash|drop|outflow|reject|rejected|lawsuit|sue|hack|exploit|ban|hawkish|rate hike|tightening|liquidation|bankruptcy|insolvency|bearish|sell-off|selloff|warning|inflation rises|sụt giảm|dòng vốn rút|bị kiện|bị hack|siết chặt|tiêu cực)\b/gi;

export function classifyCategories(text: string): { primary: string; secondary: string[] } {
  const scores: Array<[number, string]> = [];
  for (const [category, pattern] of CATEGORY_RULES) {
    const matches = text.match(pattern);
    const hits = matches ? matches.length : 0;
    if (hits > 0) {
      scores.push([hits, category]);
    }
  }
  if (scores.length === 0) {
    return { primary: "Other", secondary: [] };
  }
  scores.sort((a, b) => b[0] - a[0]);
  return {
    primary: scores[0][1],
    secondary: scores.slice(1, 3).map((s) => s[1]),
  };
}

export function lexicalSentiment(text: string): {
  label: "positive" | "negative" | "neutral";
  score: number;
  confidence: number;
} {
  const pos = (text.match(POSITIVE_TERMS) ?? []).length;
  const neg = (text.match(NEGATIVE_TERMS) ?? []).length;
  const total = pos + neg;
  if (total === 0) {
    return { label: "neutral", score: 0.0, confidence: 0.45 };
  }
  const rawScore = (pos - neg) / total;
  const confidence = Math.min(0.85, 0.5 + 0.08 * total);
  const label = rawScore > 0.15 ? "positive" : rawScore < -0.15 ? "negative" : "neutral";
  return {
    label,
    score: Math.round(rawScore * 1000) / 1000,
    confidence: Math.round(confidence * 1000) / 1000,
  };
}

export interface BaseNLPClassifier {
  engineName: string;
  modelName: string;
  classify(article: ArticleRecord, runId: string): Promise<ClassificationRecord>;
}

export class LightweightClassifier implements BaseNLPClassifier {
  engineName = "lightweight";
  modelName = "crypto-macro-lexicon-v1";

  async classify(article: ArticleRecord, runId: string): Promise<ClassificationRecord> {
    const combined = `${article.title}. ${article.summary}`;
    const assets = detectAssets(combined);
    const { score: spamScore } = computeSpamScore(article.title, article.summary);
    const sourceGroup = String(article.raw_metadata.group ?? "news");
    const relevance = computeRelevanceScore(article.title, article.summary, assets, sourceGroup);
    const { primary, secondary } = classifyCategories(combined);
    const sent = lexicalSentiment(combined);

    return {
      article_id: article.id,
      run_id: runId,
      engine: this.engineName,
      model_name: this.modelName,
      category: primary,
      secondary_categories: secondary,
      sentiment_label: sent.label,
      sentiment_score: sent.score,
      confidence: sent.confidence,
      relevance_score: relevance,
      spam_score: spamScore,
      assets_mentioned: assets,
      created_at: utcNowIso(),
    };
  }
}

export class WebhookClassifier implements BaseNLPClassifier {
  engineName = "webhook";
  modelName: string;
  private url: string;
  private token: string;
  private timeoutMs: number;
  private settings: Settings;
  private fallback = new LightweightClassifier();

  constructor(settings: Settings) {
    this.url = settings.classifier_webhook_url;
    this.token = settings.classifier_webhook_token;
    this.timeoutMs = settings.request_timeout_seconds * 1000;
    this.settings = settings;
    this.modelName = this.url || "webhook-unconfigured";
  }

  async classify(article: ArticleRecord, runId: string): Promise<ClassificationRecord> {
    const baseRecord = await this.fallback.classify(article, runId);
    if (!this.url) {
      baseRecord.engine = "webhook_fallback_lightweight";
      return baseRecord;
    }

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          article_id: article.id,
          title: article.title,
          summary: article.summary,
          language: article.language,
          source_id: article.source_id,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as Record<string, unknown>;
      const validSet = new Set<string>(VALID_CATEGORIES);
      const rawCat = String(data.category ?? baseRecord.category);
      const category = validSet.has(rawCat) ? rawCat : baseRecord.category;
      const rawSent = String(data.sentiment_label ?? baseRecord.sentiment_label).toLowerCase();
      const sentLabel =
        rawSent === "positive" || rawSent === "negative" || rawSent === "neutral"
          ? rawSent
          : baseRecord.sentiment_label;

      return {
        ...baseRecord,
        engine: this.engineName,
        model_name: String(data.model_name ?? this.url),
        category,
        sentiment_label: sentLabel,
        sentiment_score: Number(data.sentiment_score ?? baseRecord.sentiment_score),
        confidence: Number(data.confidence ?? baseRecord.confidence),
        spam_score:
          data.spam_score !== undefined ? Number(data.spam_score) : baseRecord.spam_score,
        relevance_score:
          data.relevance_score !== undefined
            ? Number(data.relevance_score)
            : baseRecord.relevance_score,
      };
    } catch (err) {
      console.warn(
        "Webhook classifier failed; falling back to lightweight:",
        sanitizeSecret(String(err), this.settings)
      );
      baseRecord.engine = "webhook_fallback_lightweight";
      return baseRecord;
    } finally {
      clearTimeout(timer);
    }
  }
}

export class DisabledClassifier implements BaseNLPClassifier {
  engineName = "disabled";
  modelName = "none";

  async classify(article: ArticleRecord, runId: string): Promise<ClassificationRecord> {
    const combined = `${article.title}. ${article.summary}`;
    const assets = detectAssets(combined);
    const { score: spamScore } = computeSpamScore(article.title, article.summary);
    const relevance = computeRelevanceScore(article.title, article.summary, assets);
    return {
      article_id: article.id,
      run_id: runId,
      engine: this.engineName,
      model_name: this.modelName,
      category: "Other",
      secondary_categories: [],
      sentiment_label: "neutral",
      sentiment_score: 0,
      confidence: 0,
      relevance_score: relevance,
      spam_score: spamScore,
      assets_mentioned: assets,
      created_at: utcNowIso(),
    };
  }
}

export function buildClassifier(settings: Settings): BaseNLPClassifier {
  const engine = (settings.nlp_engine || "lightweight").trim().toLowerCase();
  if (engine === "webhook") {
    return new WebhookClassifier(settings);
  }
  if (engine === "disabled" || engine === "none" || engine === "off") {
    return new DisabledClassifier();
  }
  return new LightweightClassifier();
}
