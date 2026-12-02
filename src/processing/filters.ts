/** Spam/promo filtering and BTC/ETH/Macro relevance prioritization. */

import { ArticleRecord, ClassificationRecord } from "../database/models.ts";

const SPAM_PATTERNS: Array<[RegExp, number, string]> = [
  [/\b(sponsored|press release|paid post|partner content|advertisement)\b/i, 0.75, "sponsored_content"],
  [/\b(airdrop|claim free|giveaway|promo code|referral code|sign[- ]?up bonus|100x gem|1000x)\b/i, 0.85, "promo_airdrop"],
  [/\b(presale|ico live|buy now before|next dogecoin|meme coin presale)\b/i, 0.8, "presale_hype"],
  [/\b(price prediction \d{4}|can .+ reach \$\d+)\b/i, 0.65, "clickbait_prediction"],
  [/\b(casino|gambling|betting bonus|slot game)\b/i, 0.9, "gambling_spam"],
  [/(tặng coin miễn phí|kèo x100|đăng ký nhận thưởng|bài tài trợ|quảng cáo)/i, 0.85, "vi_promo_spam"],
];

const ASSET_PATTERNS: Record<string, RegExp> = {
  BTC: /\b(btc|bitcoin|satoshi|lightning network|spot bitcoin etf|bitcoin etf)\b/i,
  ETH: /\b(eth|ethereum|ether|vitalik|eip-\d+|l2|layer[- ]?2|arbitrum|optimism|base|staking eth)\b/i,
  STABLECOIN: /\b(usdt|usdc|tether|circle|stablecoin|dai|pyusd)\b/i,
  MACRO:
    /\b(fed|fomc|federal reserve|powell|cpi|pce|inflation|interest rate|rate cut|rate hike|treasury|yield|dxy|dollar index|liquidity|recession|payroll|nfp|ecb|boj|tariff|gdp|lãi suất|lạm phát|cục dự trữ liên bang|thanh khoản|vĩ mô)\b/i,
  SOL: /\b(sol|solana)\b/i,
  XRP: /\b(xrp|ripple)\b/i,
};

const HIGH_SIGNAL_KEYWORDS =
  /\b(etf|blackrock|fidelity|sec|cftc|doj|fomc|cpi|pce|powell|federal reserve|rate cut|rate hike|liquidity|inflow|outflow|liquidation|open interest|funding rate|exchange reserve|whale|hack|exploit|bankruptcy|sanction|stablecoin supply|treasury yield|halving|upgrade|hard fork|pectra|dencun)\b/gi;

export function detectAssets(text: string): string[] {
  const found: string[] = [];
  for (const [asset, pattern] of Object.entries(ASSET_PATTERNS)) {
    if (pattern.test(text)) {
      found.push(asset);
    }
  }
  return found;
}

export function computeSpamScore(title: string, summary: string): { score: number; reasons: string[] } {
  const combined = `${title}\n${summary}`;
  let score = 0;
  const reasons: string[] = [];

  for (const [pattern, weight, label] of SPAM_PATTERNS) {
    if (pattern.test(combined)) {
      score = Math.max(score, weight);
      reasons.push(label);
    }
  }

  const letters = Array.from(title).filter((c) => /\p{L}/u.test(c));
  if (letters.length >= 12) {
    const upperCount = letters.filter((c) => c === c.toUpperCase() && c !== c.toLowerCase()).length;
    if (upperCount / letters.length > 0.78) {
      score = Math.min(1, score + 0.25);
      reasons.push("excessive_caps");
    }
  }

  if (title.trim().length < 12) {
    score = Math.min(1, score + 0.35);
    reasons.push("too_short");
  }

  return {
    score: Math.round(Math.min(1, score) * 1000) / 1000,
    reasons,
  };
}

export function computeRelevanceScore(
  title: string,
  summary: string,
  assets: string[],
  sourceGroup = "news"
): number {
  const combined = `${title}\n${summary}`;
  let score = 0.15;

  if (assets.includes("BTC")) score += 0.35;
  if (assets.includes("ETH")) score += 0.3;
  if (assets.includes("MACRO") || sourceGroup === "macro") score += 0.3;
  if (assets.includes("STABLECOIN")) score += 0.15;

  const matches = combined.match(HIGH_SIGNAL_KEYWORDS);
  const signalHits = matches ? matches.length : 0;
  score += Math.min(0.3, signalHits * 0.08);

  return Math.round(Math.min(1, score) * 1000) / 1000;
}

export function shouldFilterArticle(
  classification: ClassificationRecord,
  opts: { spam_threshold: number; min_relevance_score: number }
): { filtered: boolean; reason: string | null } {
  if (classification.spam_score >= opts.spam_threshold) {
    return {
      filtered: true,
      reason: `spam_score=${classification.spam_score.toFixed(2)} >= ${opts.spam_threshold.toFixed(2)}`,
    };
  }
  if (classification.relevance_score < opts.min_relevance_score) {
    return {
      filtered: true,
      reason: `relevance_score=${classification.relevance_score.toFixed(2)} < ${opts.min_relevance_score.toFixed(2)}`,
    };
  }
  return { filtered: false, reason: null };
}

export function prioritizeForGemini(
  items: Array<[ArticleRecord, ClassificationRecord]>,
  maxArticles: number
): {
  selected: Array<[ArticleRecord, ClassificationRecord]>;
  overflow: Array<[ArticleRecord, ClassificationRecord]>;
} {
  const ranked = [...items].sort((a, b) => {
    const [artA, clfA] = a;
    const [artB, clfB] = b;

    if (clfB.relevance_score !== clfA.relevance_score) {
      return clfB.relevance_score - clfA.relevance_score;
    }
    const bonusA = clfA.assets_mentioned.some((x) => x === "BTC" || x === "ETH" || x === "MACRO") ? 1 : 0;
    const bonusB = clfB.assets_mentioned.some((x) => x === "BTC" || x === "ETH" || x === "MACRO") ? 1 : 0;
    if (bonusB !== bonusA) return bonusB - bonusA;

    const pubA = artA.published_at || artA.fetched_at;
    const pubB = artB.published_at || artB.fetched_at;
    return pubB.localeCompare(pubA);
  });

  return {
    selected: ranked.slice(0, maxArticles),
    overflow: ranked.slice(maxArticles),
  };
}
