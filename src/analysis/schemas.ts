/** Structured output schemas, @google/genai responseSchema, and grounding verification. */

import { Type, type Schema } from "@google/genai";
import { ArticleRecord } from "../database/models.ts";

export interface AssetImpact {
  direction: "Bullish" | "Bearish" | "Neutral/Mixed";
  transmission_mechanism: string;
  confidence: "High" | "Medium" | "Low";
  evidence_basis: "Fact" | "Inference" | "Mixed";
}

export interface TieredArticleAnalysis {
  article_id: number;
  source_url: string;
  tier: 1 | 2;
  info_nature: "type_1_short_term_noise" | "type_2_structural_trend";
  title_summary_vi: string;
  key_facts: string[];
  tier_rationale: string;
  btc_impact: AssetImpact;
  eth_impact: AssetImpact;
  crowd_inference_chain?: string | null;
  structural_channel_and_horizon?: string | null;
  fact_vs_inference_note: string;
  uncertainty_and_unverified: string;
  verification_status: "Verified" | "Partially Verified" | "Unverified/Rumor";
}

export interface Tier3SummaryItem {
  article_id: number;
  source_url: string;
  brief_summary: string;
  reason_low_impact: string;
}

export interface ScenarioCase {
  title: string;
  description: string;
  confirmation_signals: string[];
  invalidation_conditions: string[];
  supporting_article_ids: number[];
}

export interface ScenarioSet {
  bullish_case: ScenarioCase;
  base_case: ScenarioCase;
  bearish_case: ScenarioCase;
}

export interface MarketIntelligenceReport {
  executive_summary: string;
  btc_overall_state: string;
  eth_overall_state: string;
  macro_factors: string[];
  institutional_etf_stablecoin_flows: string;
  onchain_derivatives_network: string;
  upcoming_catalysts: string[];
  tier1_items: TieredArticleAnalysis[];
  tier2_items: TieredArticleAnalysis[];
  tier3_items: Tier3SummaryItem[];
  scenarios: ScenarioSet;
  uncertainties_and_data_gaps: string[];
  disclaimer: string;
}

const ASSET_IMPACT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    direction: {
      type: Type.STRING,
      enum: ["Bullish", "Bearish", "Neutral/Mixed"],
      description:
        "Expected directional pressure. Use Neutral/Mixed whenever evidence is insufficient or two-sided.",
    },
    transmission_mechanism: {
      type: Type.STRING,
      description:
        "Explicit transmission channel: liquidity, institutional/ETF flows, cost of capital, risk appetite, supply/demand, or network/staking activity.",
    },
    confidence: {
      type: Type.STRING,
      enum: ["High", "Medium", "Low"],
      description: "Confidence in the directional assessment based strictly on input evidence.",
    },
    evidence_basis: {
      type: Type.STRING,
      enum: ["Fact", "Inference", "Mixed"],
      description: "Whether this impact is directly evidenced by facts or inferred.",
    },
  },
  required: ["direction", "transmission_mechanism", "confidence", "evidence_basis"],
};

const TIERED_ARTICLE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    article_id: {
      type: Type.INTEGER,
      description: "Exact integer article_id from the input batch.",
    },
    source_url: {
      type: Type.STRING,
      description: "Exact original URL from the input batch.",
    },
    tier: {
      type: Type.INTEGER,
      description: "1 for major macro/structural impact, 2 for moderate impact.",
    },
    info_nature: {
      type: Type.STRING,
      enum: ["type_1_short_term_noise", "type_2_structural_trend"],
      description:
        "type_1_short_term_noise (Loại 1: làn sóng ngắn hạn/tin nhiễu) or type_2_structural_trend (Loại 2: tác động cấu trúc/xu hướng chính).",
    },
    title_summary_vi: {
      type: Type.STRING,
      description: "Concise Vietnamese summary of what happened, strictly grounded in the source.",
    },
    key_facts: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Verifiable factual points directly stated in the input article.",
    },
    tier_rationale: {
      type: Type.STRING,
      description: "Why this item belongs to Tier 1 or Tier 2.",
    },
    btc_impact: ASSET_IMPACT_SCHEMA,
    eth_impact: ASSET_IMPACT_SCHEMA,
    crowd_inference_chain: {
      type: Type.STRING,
      nullable: true,
      description:
        "Required for type_1_short_term_noise: 'Tin A → thị trường suy diễn B → phản ứng C → rủi ro giá'.",
    },
    structural_channel_and_horizon: {
      type: Type.STRING,
      nullable: true,
      description:
        "Required for type_2_structural_trend: structural channel and expected horizon.",
    },
    fact_vs_inference_note: {
      type: Type.STRING,
      description: "Clear separation between stated facts vs analyst inference.",
    },
    uncertainty_and_unverified: {
      type: Type.STRING,
      description: "Missing context, conflicting data, or unverified claims to watch.",
    },
    verification_status: {
      type: Type.STRING,
      enum: ["Verified", "Partially Verified", "Unverified/Rumor"],
    },
  },
  required: [
    "article_id",
    "source_url",
    "tier",
    "info_nature",
    "title_summary_vi",
    "key_facts",
    "tier_rationale",
    "btc_impact",
    "eth_impact",
    "fact_vs_inference_note",
    "uncertainty_and_unverified",
    "verification_status",
  ],
};

const TIER3_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    article_id: { type: Type.INTEGER },
    source_url: { type: Type.STRING },
    brief_summary: { type: Type.STRING },
    reason_low_impact: { type: Type.STRING },
  },
  required: ["article_id", "source_url", "brief_summary", "reason_low_impact"],
};

const SCENARIO_CASE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    description: { type: Type.STRING },
    confirmation_signals: { type: Type.ARRAY, items: { type: Type.STRING } },
    invalidation_conditions: { type: Type.ARRAY, items: { type: Type.STRING } },
    supporting_article_ids: { type: Type.ARRAY, items: { type: Type.INTEGER } },
  },
  required: [
    "title",
    "description",
    "confirmation_signals",
    "invalidation_conditions",
    "supporting_article_ids",
  ],
};

export const MARKET_INTELLIGENCE_REPORT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    executive_summary: { type: Type.STRING },
    btc_overall_state: { type: Type.STRING },
    eth_overall_state: { type: Type.STRING },
    macro_factors: { type: Type.ARRAY, items: { type: Type.STRING } },
    institutional_etf_stablecoin_flows: { type: Type.STRING },
    onchain_derivatives_network: { type: Type.STRING },
    upcoming_catalysts: { type: Type.ARRAY, items: { type: Type.STRING } },
    tier1_items: { type: Type.ARRAY, items: TIERED_ARTICLE_SCHEMA },
    tier2_items: { type: Type.ARRAY, items: TIERED_ARTICLE_SCHEMA },
    tier3_items: { type: Type.ARRAY, items: TIER3_ITEM_SCHEMA },
    scenarios: {
      type: Type.OBJECT,
      properties: {
        bullish_case: SCENARIO_CASE_SCHEMA,
        base_case: SCENARIO_CASE_SCHEMA,
        bearish_case: SCENARIO_CASE_SCHEMA,
      },
      required: ["bullish_case", "base_case", "bearish_case"],
    },
    uncertainties_and_data_gaps: { type: Type.ARRAY, items: { type: Type.STRING } },
    disclaimer: { type: Type.STRING },
  },
  required: [
    "executive_summary",
    "btc_overall_state",
    "eth_overall_state",
    "macro_factors",
    "institutional_etf_stablecoin_flows",
    "onchain_derivatives_network",
    "upcoming_catalysts",
    "tier1_items",
    "tier2_items",
    "tier3_items",
    "scenarios",
    "uncertainties_and_data_gaps",
    "disclaimer",
  ],
};

export class SchemaGroundingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaGroundingError";
  }
}

export function validateReportGrounding(
  report: MarketIntelligenceReport,
  inputArticles: Map<number, ArticleRecord>
): MarketIntelligenceReport {
  const unknownIds = new Set<number>();

  for (const item of [...(report.tier1_items ?? []), ...(report.tier2_items ?? [])]) {
    const art = inputArticles.get(item.article_id);
    if (!art) {
      unknownIds.add(item.article_id);
    } else {
      item.source_url = art.original_url || art.normalized_url || "";
    }
  }

  for (const item of report.tier3_items ?? []) {
    const art = inputArticles.get(item.article_id);
    if (!art) {
      unknownIds.add(item.article_id);
    } else {
      item.source_url = art.original_url || art.normalized_url || "";
    }
  }

  const cases = [
    report.scenarios?.bullish_case,
    report.scenarios?.base_case,
    report.scenarios?.bearish_case,
  ];
  for (const sc of cases) {
    if (!sc) continue;
    for (const aid of sc.supporting_article_ids ?? []) {
      if (!inputArticles.has(aid)) {
        unknownIds.add(aid);
      }
    }
  }

  if (unknownIds.size > 0) {
    const sorted = Array.from(unknownIds).sort((a, b) => a - b);
    throw new SchemaGroundingError(
      `Report cited unknown article_id(s) not present in input batch: [${sorted.join(", ")}]`
    );
  }

  if (!report.disclaimer || !report.disclaimer.trim()) {
    report.disclaimer =
      "Báo cáo này là công cụ tổng hợp và phân tích thông tin phục vụ nghiên cứu, KHÔNG phải khuyến nghị đầu tư cá nhân.";
  }

  return report;
}
