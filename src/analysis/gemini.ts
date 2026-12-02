/** Gemini API client (@google/genai) with Structured Output, AI Market Agent, retries, and Mock mode. */

import { GoogleGenAI } from "@google/genai";
import { Settings, resolveGeminiApiKey, sanitizeSecret } from "../config.ts";
import { ArticleRecord, ClassificationRecord } from "../database/models.ts";
import { sleep } from "../ingestion/base.ts";
import { SYSTEM_PROMPT, buildAnalysisUserPrompt } from "./prompts.ts";
import {
  MARKET_INTELLIGENCE_REPORT_SCHEMA,
  MarketIntelligenceReport,
  SchemaGroundingError,
  Tier3SummaryItem,
  TieredArticleAnalysis,
  validateReportGrounding,
} from "./schemas.ts";

export interface AvailableAiModel {
  id: string;
  label: string;
  description: string;
}

export const AVAILABLE_AI_MODELS: AvailableAiModel[] = [
  {
    id: "gemini-4-hydrogen",
    label: "Gemini Flash (gemini-4-hydrogen) — Khuyến nghị",
    description: "Cân bằng tốt nhất giữa độ sâu phân tích vĩ mô/BTC/ETH và tốc độ phản hồi.",
  },
  {
    id: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash Lite (gemini-3.1-flash-lite)",
    description: "Tốc độ siêu nhanh, độ trễ thấp cho sàng lọc và tóm tắt nhanh lô tin lớn.",
  },
];

const ALLOWED_MODEL_IDS = new Set(AVAILABLE_AI_MODELS.map((m) => m.id));

export function resolveSupportedModel(requested?: string | null, fallback?: string): string {
  const candidate = (requested ?? "").trim();
  if (candidate && ALLOWED_MODEL_IDS.has(candidate)) {
    return candidate;
  }
  const fb = (fallback ?? "").trim();
  if (fb && ALLOWED_MODEL_IDS.has(fb)) {
    return fb;
  }
  return "gemini-4-hydrogen";
}

export class GeminiAnalysisError extends Error {
  errorCode: string;

  constructor(message: string, errorCode = "gemini_error") {
    super(message);
    this.name = "GeminiAnalysisError";
    this.errorCode = errorCode;
  }
}

export interface AnalysisResult {
  report: MarketIntelligenceReport;
  model_used: string;
  mode: "live" | "mock";
  analyzed_article_ids: number[];
}

export interface BaseAnalyzer {
  analyze(items: Array<[ArticleRecord, ClassificationRecord]>): Promise<AnalysisResult>;
}

function createGeminiClient(settings: Settings): GoogleGenAI {
  const apiKey = resolveGeminiApiKey(settings);
  if (!apiKey) {
    throw new GeminiAnalysisError(
      "Chưa có GEMINI_API_KEY. Hãy thêm biến môi trường GEMINI_API_KEY (trong .env hoặc Settings > Secrets) để kết nối trực tiếp Gemini.",
      "missing_api_key"
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export class GeminiAnalyzer implements BaseAnalyzer {
  private settings: Settings;
  private modelOverride?: string;
  private client: GoogleGenAI | null = null;

  constructor(settings: Settings, modelOverride?: string) {
    this.settings = settings;
    this.modelOverride = modelOverride;
  }

  private getClient(): GoogleGenAI {
    if (!this.client) {
      this.client = createGeminiClient(this.settings);
    }
    return this.client;
  }

  private classifyException(err: unknown): { code: string; retryable: boolean } {
    const msg = String(err).toLowerCase();
    if (
      ["api key", "api_key_invalid", "401", "403", "permission_denied", "unauthenticated"].some((k) =>
        msg.includes(k)
      )
    ) {
      return { code: "auth_error", retryable: false };
    }
    if (["quota", "resource_exhausted", "429", "rate limit"].some((k) => msg.includes(k))) {
      return { code: "quota_exceeded", retryable: true };
    }
    if (
      ["timeout", "timed out", "deadline", "503", "504", "500", "unavailable", "connection"].some((k) =>
        msg.includes(k)
      )
    ) {
      return { code: "transient_network_or_server", retryable: true };
    }
    if (["404", "not found", "model"].some((k) => msg.includes(k))) {
      return { code: "model_not_supported", retryable: false };
    }
    return { code: "gemini_api_error", retryable: false };
  }

  private parseResponse(
    rawText: string | undefined,
    includedArticles: ArticleRecord[]
  ): MarketIntelligenceReport {
    let text = (rawText ?? "").trim();
    if (!text) {
      throw new GeminiAnalysisError(
        "Gemini trả về phản hồi rỗng, không thể dựng báo cáo.",
        "empty_response"
      );
    }

    if (text.startsWith("```")) {
      const lines = text.split(/\r?\n/);
      if (lines.length >= 3 && lines[lines.length - 1].trim().startsWith("```")) {
        text = lines.slice(1, -1).join("\n").trim();
      }
    }

    let parsed: MarketIntelligenceReport;
    try {
      parsed = JSON.parse(text) as MarketIntelligenceReport;
    } catch (err) {
      throw new GeminiAnalysisError(
        `JSON trả về từ Gemini không hợp lệ: ${String(err)}`,
        "schema_validation_error"
      );
    }

    if (
      !parsed ||
      typeof parsed.executive_summary !== "string" ||
      !parsed.scenarios ||
      !parsed.scenarios.bullish_case ||
      !parsed.scenarios.base_case ||
      !parsed.scenarios.bearish_case
    ) {
      throw new GeminiAnalysisError(
        "JSON trả về từ Gemini thiếu trường bắt buộc theo schema quy định.",
        "schema_validation_error"
      );
    }

    const articleMap = new Map(includedArticles.map((a) => [a.id, a]));
    try {
      return validateReportGrounding(parsed, articleMap);
    } catch (err) {
      if (err instanceof SchemaGroundingError) {
        throw new GeminiAnalysisError(
          `Báo cáo từ Gemini vi phạm kiểm tra dẫn nguồn: ${err.message}`,
          "grounding_validation_error"
        );
      }
      throw err;
    }
  }

  async analyze(items: Array<[ArticleRecord, ClassificationRecord]>): Promise<AnalysisResult> {
    if (items.length === 0) {
      throw new GeminiAnalysisError("Không có bài viết hợp lệ để gửi sang Gemini.", "empty_batch");
    }

    const { prompt, includedArticles } = buildAnalysisUserPrompt(items);
    const client = this.getClient();
    const modelName = resolveSupportedModel(this.modelOverride, this.settings.gemini_model);
    const maxRetries = Math.max(0, this.settings.max_retries);

    let lastError: GeminiAnalysisError | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await client.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            systemInstruction: SYSTEM_PROMPT,
            responseMimeType: "application/json",
            responseSchema: MARKET_INTELLIGENCE_REPORT_SCHEMA,
          },
        });
        const report = this.parseResponse(response.text, includedArticles);
        return {
          report,
          model_used: modelName,
          mode: "live",
          analyzed_article_ids: includedArticles.map((a) => a.id),
        };
      } catch (err) {
        if (err instanceof GeminiAnalysisError) {
          lastError = err;
          if (
            (err.errorCode === "schema_validation_error" || err.errorCode === "empty_response") &&
            attempt < maxRetries
          ) {
            await sleep(1500 * (attempt + 1));
            continue;
          }
          throw err;
        }
        const { code, retryable } = this.classifyException(err);
        const safeMsg = sanitizeSecret(String(err), this.settings);
        console.warn(
          `Gemini call failed (code=${code}, attempt=${attempt + 1}/${maxRetries + 1}): ${safeMsg}`
        );
        lastError = new GeminiAnalysisError(
          `Lỗi Gemini API (${code}, model=${modelName}): ${safeMsg}`,
          code
        );
        if (retryable && attempt < maxRetries) {
          await sleep(Math.min(2000 * 2 ** attempt, 10000));
          continue;
        }
        throw lastError;
      }
    }

    throw lastError ?? new GeminiAnalysisError("Gemini analysis failed unexpectedly.");
  }
}

export async function runMarketAgentBrief(opts: {
  settings: Settings;
  model?: string;
  question: string;
  items: Array<[ArticleRecord, ClassificationRecord]>;
}): Promise<{ answer: string; model_used: string; article_count: number }> {
  const client = createGeminiClient(opts.settings);
  const modelName = resolveSupportedModel(opts.model, opts.settings.gemini_model);

  const hasArticles = opts.items.length > 0;
  let userContent: string;
  let includedCount = 0;

  if (hasArticles) {
    const { prompt: articlesPayload, includedArticles } = buildAnalysisUserPrompt(opts.items, 28000);
    includedCount = includedArticles.length;
    userContent = `${articlesPayload}\n\nYÊU CẦU PHÂN TÍCH / CÂU HỎI TỪ NGƯỜI DÙNG:\n${opts.question.trim()}`;
  } else {
    userContent =
      `Hiện tại người dùng chưa quét lô tin RSS mới trong phiên này. Hãy trả lời trực tiếp câu hỏi sau bằng kiến thức chuyên sâu về thị trường Crypto (BTC, ETH, vĩ mô, ETF, on-chain) và lưu ý rõ đây là phân tích tổng quát chưa gắn lô tin quét trực tiếp:\n\n` +
      opts.question.trim();
  }

  const agentSystemPrompt = `Bạn là AI Market Analysis Agent của hệ thống Local Crypto Market Intelligence.
Nhiệm vụ của bạn là phân tích dữ liệu tin tức thị trường Crypto (BTC, ETH, vĩ mô, ETF, on-chain, pháp lý) và trả lời trực tiếp câu hỏi của người dùng.

QUY TẮC:
1. Nếu có INPUT_ARTICLES_JSON, chỉ dựa trên các bài viết được cung cấp và trích dẫn rõ mã bài [#ID] cùng tên nguồn. Không bịa giá hay số liệu chưa xác nhận.
2. Tách rõ:
   - Tác động ngắn hạn (Loại 1: tâm lý/nhiễu) vs Tác động cấu trúc (Loại 2: thanh khoản, lãi suất, ETF, pháp lý).
   - Chiều hướng riêng cho BTC và ETH (Bullish / Bearish / Neutral/Mixed) kèm cơ chế truyền dẫn.
   - Rủi ro & điểm cần kiểm chứng thêm.
3. Viết bằng tiếng Việt súc tích, rõ ràng, có cấu trúc gạch đầu dòng dễ đọc. Không đưa khuyến nghị mua/bán cá nhân.`;

  try {
    const response = await client.models.generateContent({
      model: modelName,
      contents: userContent,
      config: {
        systemInstruction: agentSystemPrompt,
      },
    });
    const text = (response.text ?? "").trim();
    if (!text) {
      throw new GeminiAnalysisError("AI Agent trả về phản hồi rỗng.", "empty_response");
    }
    return {
      answer: text,
      model_used: modelName,
      article_count: includedCount,
    };
  } catch (err) {
    if (err instanceof GeminiAnalysisError) throw err;
    throw new GeminiAnalysisError(
      `Lỗi AI Agent (${modelName}): ${sanitizeSecret(String(err), opts.settings)}`,
      "gemini_api_error"
    );
  }
}

export class MockGeminiAnalyzer implements BaseAnalyzer {
  modelName: string;

  constructor(modelName = "mock-offline-analyzer") {
    this.modelName = modelName;
  }

  async analyze(items: Array<[ArticleRecord, ClassificationRecord]>): Promise<AnalysisResult> {
    if (items.length === 0) {
      throw new GeminiAnalysisError(
        "Không có bài viết để phân tích trong chế độ mock.",
        "empty_batch"
      );
    }

    const tier1: TieredArticleAnalysis[] = [];
    const tier2: TieredArticleAnalysis[] = [];
    const tier3: Tier3SummaryItem[] = [];
    const macroFactors: string[] = [];

    for (const [article, clf] of items) {
      const url = article.original_url || article.normalized_url || "";
      const isTier1 =
        ["Macro", "Regulation", "Market/ETF/Flows", "Security"].includes(clf.category) &&
        clf.relevance_score >= 0.45;
      const isTier2 =
        !isTier1 &&
        (clf.relevance_score >= 0.3 ||
          ["On-chain", "Derivatives", "Technology"].includes(clf.category));

      if (clf.category === "Macro") {
        macroFactors.push(`[Article #${article.id}] ${article.title}`);
      }

      if (isTier1 || isTier2) {
        const tierNum: 1 | 2 = isTier1 ? 1 : 2;
        const direction: "Bullish" | "Bearish" | "Neutral/Mixed" =
          clf.sentiment_label === "positive"
            ? "Bullish"
            : clf.sentiment_label === "negative"
              ? "Bearish"
              : "Neutral/Mixed";
        const isStructural = ["Macro", "Regulation", "Market/ETF/Flows", "Technology"].includes(
          clf.category
        );
        const infoNature = isStructural ? "type_2_structural_trend" : "type_1_short_term_noise";
        const btcDir =
          clf.assets_mentioned.includes("BTC") || clf.assets_mentioned.includes("MACRO")
            ? direction
            : "Neutral/Mixed";
        const ethDir =
          clf.assets_mentioned.includes("ETH") || clf.assets_mentioned.includes("MACRO")
            ? direction
            : "Neutral/Mixed";

        const card: TieredArticleAnalysis = {
          article_id: article.id,
          source_url: url,
          tier: tierNum,
          info_nature: infoNature,
          title_summary_vi: `[MOCK] ${article.title}`,
          key_facts: [article.summary.slice(0, 220) || article.title],
          tier_rationale: `Phân loại tự động (mock) dựa trên nhóm ${clf.category} và điểm liên quan ${clf.relevance_score.toFixed(2)}.`,
          btc_impact: {
            direction: btcDir,
            transmission_mechanism: `Kênh tác động mô phỏng theo nhóm ${clf.category} và khẩu vị rủi ro đối với BTC.`,
            confidence: "Low",
            evidence_basis: "Inference",
          },
          eth_impact: {
            direction: ethDir,
            transmission_mechanism: `Kênh tác động mô phỏng theo nhóm ${clf.category} và hoạt động hệ sinh thái ETH.`,
            confidence: "Low",
            evidence_basis: "Inference",
          },
          crowd_inference_chain:
            infoNature === "type_1_short_term_noise"
              ? `Tin A (${article.title.slice(0, 70)}) → thị trường suy diễn B (tâm lý ngắn hạn) → phản ứng C (biến động thanh khoản cục bộ) → rủi ro giá hai chiều`
              : null,
          structural_channel_and_horizon:
            infoNature === "type_2_structural_trend"
              ? `Kênh cấu trúc (${clf.category}); khung thời gian theo dõi trung hạn.`
              : null,
          fact_vs_inference_note:
            "Dữ kiện lấy từ tiêu đề/tóm tắt nguồn; đánh giá chiều hướng là suy luận mock để kiểm thử.",
          uncertainty_and_unverified:
            "Chế độ MOCK không gọi Gemini API thật; hãy tắt Mock để phân tích thực tế bằng Gemini Agent.",
          verification_status: clf.category === "Rumor" ? "Unverified/Rumor" : "Partially Verified",
        };

        if (tierNum === 1) tier1.push(card);
        else tier2.push(card);
      } else {
        tier3.push({
          article_id: article.id,
          source_url: url,
          brief_summary: `[MOCK] ${article.title}`,
          reason_low_impact: `Điểm liên quan thấp (${clf.relevance_score.toFixed(2)}) hoặc tin ngắn ít tác động vĩ mô.`,
        });
      }
    }

    const includedIds = items.map(([a]) => a.id);
    const report: MarketIntelligenceReport = {
      executive_summary: `[MOCK / TEST MODE] Đã xử lý ${items.length} bài viết mới (${tier1.length} Tier 1, ${tier2.length} Tier 2, ${tier3.length} Tier 3). Đây là đầu ra mô phỏng ngoại tuyến để kiểm thử luồng xử lý, KHÔNG phải phân tích thực từ Gemini.`,
      btc_overall_state:
        "Trạng thái mô phỏng (Mock): Hãy tắt chế độ Mock để chạy Gemini AI Agent phân tích sâu dòng tiền BTC.",
      eth_overall_state:
        "Trạng thái mô phỏng (Mock): Hãy tắt chế độ Mock để chạy Gemini AI Agent phân tích sâu hệ sinh thái ETH.",
      macro_factors:
        macroFactors.length > 0
          ? macroFactors
          : ["Không có tin vĩ mô nổi bật trong lô dữ liệu kiểm thử này."],
      institutional_etf_stablecoin_flows:
        "Chế độ Mock không trích xuất số liệu ETF/stablecoin định lượng ngoài văn bản nguồn.",
      onchain_derivatives_network:
        "Chế độ Mock không tự suy diễn số liệu on-chain/derivatives ngoài các nguồn đã bật.",
      upcoming_catalysts: [
        "Kiểm tra các sự kiện vĩ mô/nâng cấp được đề cập trực tiếp trong các bài Tier 1–2.",
      ],
      tier1_items: tier1,
      tier2_items: tier2,
      tier3_items: tier3,
      scenarios: {
        bullish_case: {
          title: "Kịch bản tích cực (Mock)",
          description:
            "Dòng tin hỗ trợ thanh khoản và tổ chức tiếp tục duy trì mà không xuất hiện cú sốc pháp lý/bảo mật.",
          confirmation_signals: [
            "Các nguồn chính thống xác nhận dòng vốn ròng dương hoặc tín hiệu vĩ mô nới lỏng.",
          ],
          invalidation_conditions: [
            "Xuất hiện tin bác bỏ hoặc dữ liệu vĩ mô đảo chiều thắt chặt.",
          ],
          supporting_article_ids: includedIds.slice(0, 3),
        },
        base_case: {
          title: "Kịch bản cơ sở (Mock)",
          description:
            "Thị trường phân hóa và hấp thụ thông tin trong biên độ hẹp khi chưa có catalyst cấu trúc rõ rệt.",
          confirmation_signals: [
            "Tin tức hai chiều đan xen và độ tin cậy hướng đi ở mức Neutral/Mixed.",
          ],
          invalidation_conditions: [
            "Xuất hiện sự kiện Tier 1 có xác nhận chính thức làm thay đổi kỳ vọng thanh khoản.",
          ],
          supporting_article_ids: includedIds.slice(0, 3),
        },
        bearish_case: {
          title: "Kịch bản tiêu cực (Mock)",
          description:
            "Rủi ro vĩ mô thắt chặt, pháp lý bất lợi hoặc sự cố bảo mật kích hoạt áp lực giảm đòn bẩy.",
          confirmation_signals: [
            "Gia tăng tin tức tiêu cực được xác minh ở nhóm Macro/Regulation/Security.",
          ],
          invalidation_conditions: [
            "Rủi ro được kiểm soát nhanh và thanh khoản tổ chức ổn định trở lại.",
          ],
          supporting_article_ids: includedIds.slice(0, 3),
        },
      },
      uncertainties_and_data_gaps: [
        "Báo cáo được tạo ở chế độ MOCK/TEST (không tiêu tốn Gemini API).",
        "Dữ liệu X và CryptoQuant chỉ có mặt khi người dùng cấu hình API key hợp lệ và bật nguồn trong config/sources.yaml.",
      ],
      disclaimer:
        "[MOCK / TEST MODE] Đây là đầu ra mô phỏng phục vụ kiểm thử hệ thống, KHÔNG phải phân tích thị trường thực và KHÔNG phải khuyến nghị đầu tư.",
    };

    validateReportGrounding(report, new Map(items.map(([a]) => [a.id, a])));
    return {
      report,
      model_used: this.modelName,
      mode: "mock",
      analyzed_article_ids: includedIds,
    };
  }
}
