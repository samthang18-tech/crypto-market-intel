/** Unified application service orchestrating ingestion, dedup, NLP, Gemini AI Agent, reporting, and diagnostics. */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AVAILABLE_AI_MODELS,
  BaseAnalyzer,
  GeminiAnalyzer,
  MockGeminiAnalyzer,
  resolveSupportedModel,
  runMarketAgentBrief,
} from "../analysis/gemini.ts";
import { MarketIntelligenceReport } from "../analysis/schemas.ts";
import {
  BASE_DIR,
  Settings,
  SourceConfig,
  hasRequiredCredential,
  loadSourcesConfig,
  maskedSettingsSummary,
  resolveGeminiApiKey,
  sanitizeSecret,
} from "../config.ts";
import {
  ArticleRecord,
  ArticleStatus,
  ClassificationRecord,
  ReportRecord,
  ScanRunRecord,
  ScanRunStatus,
} from "../database/models.ts";
import { Repository, utcNowIso } from "../database/repository.ts";
import { connectorResultToSummary } from "../ingestion/base.ts";
import { IngestionManager } from "../ingestion/manager.ts";
import { BaseNLPClassifier, buildClassifier } from "../processing/classifier.ts";
import { Deduplicator } from "../processing/dedup.ts";
import { prioritizeForGemini, shouldFilterArticle } from "../processing/filters.ts";

export function generateRunId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ts = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}_${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const suffix = crypto.randomBytes(3).toString("hex");
  return `run_${ts}_${suffix}`;
}

export function renderMarkdownReport(
  report: MarketIntelligenceReport,
  run: ScanRunRecord,
  articleMap: Map<number, ArticleRecord>
): string {
  const lines: string[] = [
    `# Báo Cáo Tình Báo Thị Trường Crypto — \`${run.id}\``,
    "",
    `- **Thời điểm tạo (UTC):** ${run.finished_at || utcNowIso()}`,
    `- **Chế độ:** \`${run.mode}\` | **Model:** \`${run.gemini_model}\` | **NLP Engine:** \`${run.nlp_engine}\``,
    `- **Thống kê lượt quét:** Thu thập \`${run.articles_fetched}\` | Mới \`${run.articles_new}\` | Trùng \`${run.articles_duplicate}\` | Lọc nhiễu \`${run.articles_filtered}\` | Đã phân tích \`${run.articles_analyzed}\``,
    "",
    `> **Lưu ý:** ${report.disclaimer}`,
    "",
    "## 1. Tóm tắt điều hành",
    report.executive_summary,
    "",
    "### Trạng thái chung BTC & ETH",
    `- **BTC:** ${report.btc_overall_state}`,
    `- **ETH:** ${report.eth_overall_state}`,
    "",
    "## 2. Bối cảnh Vĩ mô, Dòng tiền & On-chain",
    "### Yếu tố vĩ mô đáng chú ý",
  ];

  const macros =
    report.macro_factors.length > 0
      ? report.macro_factors
      : ["Không có yếu tố vĩ mô nổi bật trong lô dữ liệu này."];
  for (const factor of macros) lines.push(`- ${factor}`);

  lines.push(
    "",
    "### Dòng tiền tổ chức / ETF / Stablecoin",
    report.institutional_etf_stablecoin_flows,
    "",
    "### On-chain, Phái sinh & Hoạt động mạng lưới",
    report.onchain_derivatives_network,
    "",
    "### Catalyst sắp tới"
  );
  const catalysts =
    report.upcoming_catalysts.length > 0
      ? report.upcoming_catalysts
      : ["Không có catalyst cụ thể nào được nêu trong dữ liệu thu thập."];
  for (const cat of catalysts) lines.push(`- ${cat}`);

  const appendTier = (title: string, items: MarketIntelligenceReport["tier1_items"]) => {
    lines.push("", `## ${title}`);
    if (!items.length) {
      lines.push("_Không có tin thuộc phân tầng này trong lượt quét._");
      return;
    }
    for (const item of items) {
      const art = articleMap.get(item.article_id);
      const srcName = art?.source_name ?? "Unknown source";
      const pubAt = art?.published_at ?? "Không rõ thời gian";
      const url = item.source_url || art?.original_url || "";
      const natureLabel =
        item.info_nature === "type_2_structural_trend"
          ? "Loại 2 – Tác động cấu trúc / xu hướng chính"
          : "Loại 1 – Làn sóng ngắn hạn / tin nhiễu";
      lines.push(
        `### [#${item.article_id}] ${item.title_summary_vi}`,
        `- **Nguồn:** ${srcName} | **Thời điểm:** ${pubAt} | **Xác minh:** \`${item.verification_status}\``,
        `- **Bản chất thông tin:** ${natureLabel}`,
        `- **Lý do xếp Tier ${item.tier}:** ${item.tier_rationale}`,
        `- **Tác động BTC:** \`${item.btc_impact.direction}\` (Confidence: \`${item.btc_impact.confidence}\`, Basis: \`${item.btc_impact.evidence_basis}\`) — ${item.btc_impact.transmission_mechanism}`,
        `- **Tác động ETH:** \`${item.eth_impact.direction}\` (Confidence: \`${item.eth_impact.confidence}\`, Basis: \`${item.eth_impact.evidence_basis}\`) — ${item.eth_impact.transmission_mechanism}`
      );
      if (item.crowd_inference_chain) {
        lines.push(`- **Chuỗi suy diễn đám đông (Loại 1):** ${item.crowd_inference_chain}`);
      }
      if (item.structural_channel_and_horizon) {
        lines.push(`- **Kênh cấu trúc & khung thời gian (Loại 2):** ${item.structural_channel_and_horizon}`);
      }
      lines.push(
        `- **Dữ kiện vs Suy luận:** ${item.fact_vs_inference_note}`,
        `- **Bất định / Cần theo dõi:** ${item.uncertainty_and_unverified}`
      );
      if (url) lines.push(`- **Link gốc:** ${url}`);
      lines.push("");
    }
  };

  appendTier("3. Tier 1 — Tác động mạnh", report.tier1_items);
  appendTier("4. Tier 2 — Tác động trung bình", report.tier2_items);

  lines.push("", "## 5. Tier 3 — Nhiễu / Ít tác động");
  if (!report.tier3_items.length) {
    lines.push("_Không có tin Tier 3._");
  } else {
    for (const item of report.tier3_items) {
      const art = articleMap.get(item.article_id);
      const url = item.source_url || art?.original_url || "";
      const linkPart = url ? ` ([Nguồn](${url}))` : "";
      lines.push(`- **[#${item.article_id}]** ${item.brief_summary} — _${item.reason_low_impact}_${linkPart}`);
    }
  }

  lines.push("", "## 6. Kịch bản thị trường");
  for (const [label, sc] of [
    ["Tích cực (Bullish Case)", report.scenarios.bullish_case] as const,
    ["Cơ sở (Base Case)", report.scenarios.base_case] as const,
    ["Tiêu cực (Bearish Case)", report.scenarios.bearish_case] as const,
  ]) {
    lines.push(
      `### ${label}: ${sc.title}`,
      sc.description,
      `- **Điều kiện xác nhận:** ${sc.confirmation_signals.join("; ")}`,
      `- **Điều kiện vô hiệu:** ${sc.invalidation_conditions.join("; ")}`,
      `- **Bài nguồn hỗ trợ:** [${sc.supporting_article_ids.join(", ")}]`,
      ""
    );
  }

  lines.push("## 7. Điểm chưa chắc chắn & Khoảng trống dữ liệu");
  for (const gap of report.uncertainties_and_data_gaps) lines.push(`- ${gap}`);

  lines.push("", "## 8. Danh sách nguồn & Liên kết gốc");
  for (const [aid, art] of articleMap.entries()) {
    const url = art.original_url || art.normalized_url || "(không có URL)";
    lines.push(`- \`[#${aid}]\` **${art.source_name}** — ${art.title} (${url})`);
  }

  return `${lines.join("\n").trim()}\n`;
}

export interface SourceDiagnostic {
  id: string;
  name: string;
  group: string;
  connector: string;
  enabled: boolean;
  api_key_env: string | null;
  status: string;
  note: string;
  notes: string;
}

export class IntelligenceService {
  settings: Settings;
  repo: Repository;
  ingestionManager: IngestionManager;
  private classifier: BaseNLPClassifier | null = null;
  private activeRunId: string | null = null;

  constructor(settings: Settings, repo?: Repository) {
    this.settings = settings;
    this.repo = repo ?? new Repository();
    this.ingestionManager = new IngestionManager();
  }

  get active_run_id(): string | null {
    return this.activeRunId;
  }

  get hasGeminiKey(): boolean {
    return Boolean(resolveGeminiApiKey(this.settings));
  }

  get availableModels() {
    return AVAILABLE_AI_MODELS;
  }

  get defaultModel(): string {
    return resolveSupportedModel(this.settings.gemini_model);
  }

  getSources(): SourceConfig[] {
    return loadSourcesConfig(this.settings);
  }

  private getClassifier(): BaseNLPClassifier {
    if (!this.classifier) {
      this.classifier = buildClassifier(this.settings);
    }
    return this.classifier;
  }

  private getAnalyzer(mockAi: boolean, modelOverride?: string): BaseAnalyzer {
    if (mockAi) return new MockGeminiAnalyzer();
    return new GeminiAnalyzer(this.settings, modelOverride);
  }

  startBackgroundScan(opts: {
    trigger_source?: string;
    dry_run?: boolean;
    mock_ai?: boolean;
    retry_failed?: boolean;
    source_ids?: Set<string> | null;
    model?: string | null;
  }): { runId: string | null; error: string | null } {
    if (this.activeRunId) {
      return {
        runId: null,
        error: `Đang có lượt quét đang chạy (${this.activeRunId}). Vui lòng đợi hoàn tất.`,
      };
    }

    const dryRun = Boolean(opts.dry_run);
    const mockAi = Boolean(opts.mock_ai);
    const chosenModel = resolveSupportedModel(opts.model, this.settings.gemini_model);
    const runId = generateRunId();
    const mode = dryRun ? "dry_run" : mockAi ? "mock" : "live";
    const modelLabel = mockAi ? "mock-offline-analyzer" : chosenModel;

    this.repo.createScanRun({
      run_id: runId,
      trigger_source: opts.trigger_source ?? "web",
      mode,
      gemini_model: modelLabel,
      nlp_engine: this.settings.nlp_engine,
    });
    this.activeRunId = runId;

    void this.executeScanBody({
      runId,
      dryRun,
      mockAi,
      retryFailed: Boolean(opts.retry_failed),
      sourceIds: opts.source_ids ?? null,
      chosenModel,
    }).finally(() => {
      this.activeRunId = null;
    });

    return { runId, error: null };
  }

  /** Run live Gemini AI Agent directly on existing collected articles to create a fresh structured AI report. */
  async runAgentReportOnExisting(opts: {
    run_id?: string | null;
    model?: string | null;
  }): Promise<{ runId: string; reportUrl: string; modelUsed: string; articleCount: number }> {
    const chosenModel = resolveSupportedModel(opts.model, this.settings.gemini_model);
    const rows = this.repo.listArticles({
      run_id: opts.run_id || null,
      limit: 80,
    });

    const classifier = this.getClassifier();
    const pairs: Array<[ArticleRecord, ClassificationRecord]> = [];
    for (const row of rows) {
      if (row.status === ArticleStatus.FILTERED_OUT && !row.manual_reanalyze) continue;
      const art = this.repo.getArticle(row.id);
      if (!art) continue;
      let clf = this.repo.getClassification(art.id);
      if (!clf) {
        clf = await classifier.classify(art, art.last_run_id);
        this.repo.upsertClassification(clf);
      }
      pairs.push([art, clf]);
    }

    const { selected } = prioritizeForGemini(pairs, this.settings.max_articles_to_gemini);
    if (selected.length === 0) {
      throw new Error("Chưa có bài viết hợp lệ nào trong kho. Hãy chạy 'Quét tin mới nhất' trước.");
    }

    const runId = generateRunId();
    this.repo.createScanRun({
      run_id: runId,
      trigger_source: "ai_agent",
      mode: "live",
      gemini_model: chosenModel,
      nlp_engine: this.settings.nlp_engine,
    });
    this.repo.appendScanProgress(
      runId,
      "analysis",
      `AI Agent (${chosenModel}) đang phân tích ${selected.length} bài viết thị trường đã thu thập...`
    );

    const analyzer = new GeminiAnalyzer(this.settings, chosenModel);
    try {
      const result = await analyzer.analyze(selected);
      const analyzedSet = new Set(result.analyzed_article_ids);
      for (const [art] of selected) {
        if (analyzedSet.has(art.id)) {
          this.repo.updateArticleStatus(art.id, ArticleStatus.ANALYZED, {
            run_id: runId,
            clear_manual_reanalyze: true,
          });
        }
      }

      const updatedRun = this.repo.updateScanRun(runId, {
        status: ScanRunStatus.COMPLETED,
        articles_fetched: selected.length,
        articles_analyzed: result.analyzed_article_ids.length,
        finished_at: utcNowIso(),
      });

      const articleMap = new Map<number, ArticleRecord>();
      for (const [art] of selected) {
        if (analyzedSet.has(art.id)) articleMap.set(art.id, art);
      }

      let mdPath: string | null = null;
      if (updatedRun) {
        try {
          fs.mkdirSync(this.settings.reports_dir, { recursive: true });
          mdPath = path.join(this.settings.reports_dir, `${runId}.md`);
          fs.writeFileSync(mdPath, renderMarkdownReport(result.report, updatedRun, articleMap), "utf-8");
        } catch {
          mdPath = null;
        }
      }

      this.repo.saveReport({
        run_id: runId,
        model_used: result.model_used,
        mode: result.mode,
        article_count: result.analyzed_article_ids.length,
        report_data: result.report as unknown as Record<string, unknown>,
        markdown_path: mdPath,
      });

      this.repo.appendScanProgress(
        runId,
        "complete",
        `AI Agent hoàn tất phân tích ${result.analyzed_article_ids.length} bài.`
      );

      return {
        runId,
        reportUrl: `/reports/${runId}`,
        modelUsed: result.model_used,
        articleCount: result.analyzed_article_ids.length,
      };
    } catch (err) {
      const safeErr = sanitizeSecret(String(err instanceof Error ? err.message : err), this.settings);
      this.repo.appendScanProgress(runId, "analysis", `AI Agent lỗi: ${safeErr}`, "error");
      this.repo.updateScanRun(runId, {
        status: ScanRunStatus.FAILED,
        error_summary: safeErr,
        finished_at: utcNowIso(),
      });
      throw new Error(safeErr);
    }
  }

  /** Run an interactive AI Agent Q&A / deep-dive brief grounded strictly in collected articles. */
  async askMarketAgent(opts: {
    question: string;
    run_id?: string | null;
    model?: string | null;
  }): Promise<{ answer: string; model_used: string; article_count: number }> {
    const rows = this.repo.listArticles({
      run_id: opts.run_id || null,
      limit: 60,
    });
    const classifier = this.getClassifier();
    const pairs: Array<[ArticleRecord, ClassificationRecord]> = [];
    for (const row of rows) {
      if (row.status === ArticleStatus.FILTERED_OUT && !row.manual_reanalyze) continue;
      const art = this.repo.getArticle(row.id);
      if (!art) continue;
      let clf = this.repo.getClassification(art.id);
      if (!clf) {
        clf = await classifier.classify(art, art.last_run_id);
        this.repo.upsertClassification(clf);
      }
      pairs.push([art, clf]);
    }
    const { selected } = prioritizeForGemini(pairs, this.settings.max_articles_to_gemini);
    return runMarketAgentBrief({
      settings: this.settings,
      model: opts.model ?? undefined,
      question: opts.question,
      items: selected,
    });
  }

  private async executeScanBody(opts: {
    runId: string;
    dryRun: boolean;
    mockAi: boolean;
    retryFailed: boolean;
    sourceIds: Set<string> | null;
    chosenModel: string;
  }): Promise<void> {
    const { runId, dryRun, mockAi, retryFailed, sourceIds, chosenModel } = opts;
    const progress = (step: string, detail: string, level = "info") => {
      this.repo.appendScanProgress(runId, step, detail, level);
    };

    try {
      const sources = this.getSources();
      const enabledSources = sources.filter(
        (s) => s.enabled && (!sourceIds || sourceIds.has(s.id))
      );
      progress(
        "init",
        `Bắt đầu lượt quét thủ công (${enabledSources.length} nguồn đang bật / ${sources.length} nguồn cấu hình).`
      );

      // Step 1: Multi-source ingestion
      const { articles: rawArticles, results: sourceResults } =
        await this.ingestionManager.fetchAll(sources, this.settings, {
          source_filter: sourceIds,
          progress_cb: progress,
        });

      const sourceSummaries = sourceResults.map(connectorResultToSummary);
      const attempted = sourceResults.filter((r) => r.status !== "disabled").length;
      const succeeded = sourceResults.filter((r) => r.status === "ok").length;
      const failedSources = sourceResults.filter((r) => r.status === "error").length;

      this.repo.updateScanRun(runId, {
        sources_attempted: attempted,
        sources_succeeded: succeeded,
        sources_failed: failedSources,
        articles_fetched: rawArticles.length,
        source_results: sourceSummaries,
      });

      // Step 2: Multi-layer deduplication
      progress("dedup", `Đang kiểm tra trùng lặp đa lớp cho ${rawArticles.length} bài thu thập...`);
      const deduper = new Deduplicator(this.repo);
      const dedupOutcome = deduper.processBatch(rawArticles, runId, {
        include_failed_retries: retryFailed,
        max_retries: this.settings.max_retries,
      });
      progress(
        "dedup",
        `Hoàn tất dedup: ${dedupOutcome.new_articles.length} bài mới, ${dedupOutcome.duplicate_count} bài trùng bị bỏ qua` +
          (dedupOutcome.reanalyze_articles.length > 0
            ? `, ${dedupOutcome.reanalyze_articles.length} bài chọn phân tích lại.`
            : ".")
      );

      this.repo.updateScanRun(runId, {
        articles_new: dedupOutcome.new_articles.length,
        articles_duplicate: dedupOutcome.duplicate_count,
      });

      // Step 3: NLP classification & spam/relevance filtering
      const candidateArticles = [
        ...dedupOutcome.new_articles,
        ...dedupOutcome.reanalyze_articles,
      ];
      const newIds = new Set(dedupOutcome.new_articles.map((a) => a.id));
      const classifier = this.getClassifier();
      const eligible: Array<[ArticleRecord, ClassificationRecord]> = [];
      let filteredCount = 0;

      if (candidateArticles.length > 0) {
        progress(
          "nlp",
          `Đang tiền xử lý và phân loại ${candidateArticles.length} bài bằng engine '${this.settings.nlp_engine}'...`
        );
      }

      for (const article of candidateArticles) {
        const existingClf = this.repo.getClassification(article.id);
        let clf: ClassificationRecord;
        if (existingClf && !newIds.has(article.id)) {
          clf = existingClf;
        } else {
          clf = await classifier.classify(article, runId);
          this.repo.upsertClassification(clf);
        }

        const { filtered, reason } = shouldFilterArticle(clf, {
          spam_threshold: this.settings.spam_score_threshold,
          min_relevance_score: this.settings.min_relevance_score,
        });

        if (filtered && !article.manual_reanalyze) {
          filteredCount += 1;
          this.repo.updateArticleStatus(article.id, ArticleStatus.FILTERED_OUT, {
            run_id: runId,
            filter_reason: reason,
          });
        } else {
          this.repo.updateArticleStatus(article.id, ArticleStatus.CLASSIFIED, {
            run_id: runId,
          });
          eligible.push([article, clf]);
        }
      }

      this.repo.updateScanRun(runId, { articles_filtered: filteredCount });

      const { selected, overflow } = prioritizeForGemini(
        eligible,
        this.settings.max_articles_to_gemini
      );
      if (overflow.length > 0) {
        progress(
          "filter",
          `Giới hạn gửi Gemini là ${this.settings.max_articles_to_gemini} bài; đã chọn ${selected.length} bài ưu tiên BTC/ETH/Macro, giữ lại ${overflow.length} bài ở trạng thái classified.`,
          "warning"
        );
      }

      if (dryRun) {
        progress(
          "dry_run",
          `Chế độ dry-run hoàn tất: có ${selected.length} bài đủ điều kiện phân tích (không gọi Gemini API).`
        );
        this.repo.updateScanRun(runId, {
          status: ScanRunStatus.DRY_RUN_DONE,
          finished_at: utcNowIso(),
        });
        return;
      }

      if (selected.length === 0) {
        progress(
          "complete",
          "Không có bài viết mới đủ điều kiện phân tích (tất cả đều đã kiểm tra trước đó hoặc bị lọc nhiễu).",
          "info"
        );
        const runStatus =
          failedSources > 0 && succeeded === 0
            ? ScanRunStatus.PARTIAL_ERROR
            : ScanRunStatus.NO_NEW_ARTICLES;
        this.repo.updateScanRun(runId, {
          status: runStatus,
          error_summary: failedSources > 0 ? `${failedSources} nguồn gặp lỗi khi thu thập.` : null,
          finished_at: utcNowIso(),
        });
        return;
      }

      // Step 4: Gemini AI Agent (or Mock) structured analysis
      const analyzer = this.getAnalyzer(mockAi, chosenModel);
      const modeNote = mockAi
        ? "chế độ MOCK (ngoại tuyến)"
        : `Gemini AI Agent (${chosenModel})`;
      progress("analysis", `Đang phân tích ${selected.length} bài mới qua ${modeNote}...`);

      let result;
      try {
        result = await analyzer.analyze(selected);
      } catch (err) {
        const safeErr = sanitizeSecret(String(err instanceof Error ? err.message : err), this.settings);
        progress("analysis", `Phân tích thất bại: ${safeErr}`, "error");
        for (const [art] of selected) {
          this.repo.updateArticleStatus(art.id, ArticleStatus.FAILED, {
            run_id: runId,
            last_error: safeErr.slice(0, 500),
            increment_retry: true,
          });
        }
        this.repo.updateScanRun(runId, {
          status: ScanRunStatus.FAILED,
          articles_failed: selected.length,
          error_summary: safeErr,
          finished_at: utcNowIso(),
        });
        return;
      }

      // Step 5: Persist report, write Markdown, mark analyzed
      const analyzedSet = new Set(result.analyzed_article_ids);
      for (const [art] of selected) {
        if (analyzedSet.has(art.id)) {
          this.repo.updateArticleStatus(art.id, ArticleStatus.ANALYZED, {
            run_id: runId,
            clear_manual_reanalyze: true,
          });
        }
      }

      const runStatus = failedSources > 0 ? ScanRunStatus.PARTIAL_ERROR : ScanRunStatus.COMPLETED;
      const errSum = failedSources > 0 ? `Hoàn tất kèm ${failedSources} nguồn lỗi.` : null;
      const updatedRun = this.repo.updateScanRun(runId, {
        status: runStatus,
        articles_analyzed: result.analyzed_article_ids.length,
        error_summary: errSum,
        finished_at: utcNowIso(),
      });

      const articleMap = new Map<number, ArticleRecord>();
      for (const [art] of selected) {
        if (analyzedSet.has(art.id)) articleMap.set(art.id, art);
      }

      let mdPath: string | null = null;
      if (updatedRun) {
        try {
          fs.mkdirSync(this.settings.reports_dir, { recursive: true });
          mdPath = path.join(this.settings.reports_dir, `${runId}.md`);
          fs.writeFileSync(mdPath, renderMarkdownReport(result.report, updatedRun, articleMap), "utf-8");
        } catch {
          mdPath = null;
        }
      }

      this.repo.saveReport({
        run_id: runId,
        model_used: result.model_used,
        mode: result.mode,
        article_count: result.analyzed_article_ids.length,
        report_data: result.report as unknown as Record<string, unknown>,
        markdown_path: mdPath,
      });

      progress(
        "complete",
        `Đã tạo báo cáo thành công cho ${result.analyzed_article_ids.length} bài (Tier 1: ${result.report.tier1_items.length}, Tier 2: ${result.report.tier2_items.length}, Tier 3: ${result.report.tier3_items.length}).`
      );
    } catch (err) {
      const safeErr = sanitizeSecret(String(err instanceof Error ? err.message : err), this.settings);
      progress("error", `Lỗi hệ thống không mong muốn: ${safeErr}`, "error");
      this.repo.updateScanRun(runId, {
        status: ScanRunStatus.FAILED,
        error_summary: safeErr,
        finished_at: utcNowIso(),
      });
    }
  }

  // ------------------------------------------------------------------
  // Reporting View Helpers
  // ------------------------------------------------------------------
  getEnrichedReport(opts: {
    run_id?: string | null;
    tier_filter?: number | null;
    category_filter?: string | null;
    asset_filter?: string | null;
    source_filter?: string | null;
  }): {
    report: ReportRecord;
    run: ScanRunRecord | null;
    data: MarketIntelligenceReport;
    tier1_items: Array<Record<string, unknown>>;
    tier2_items: Array<Record<string, unknown>>;
    tier3_items: Array<Record<string, unknown>>;
    available_sources: Array<[string, string]>;
    available_categories: string[];
  } | null {
    const report = opts.run_id
      ? this.repo.getReportByRunId(opts.run_id)
      : this.repo.getLatestReport();
    if (!report) return null;

    const run = this.repo.getScanRun(report.run_id);
    const data = report.report_data as unknown as MarketIntelligenceReport;

    const allIds: number[] = [];
    for (const item of [
      ...(data.tier1_items ?? []),
      ...(data.tier2_items ?? []),
      ...(data.tier3_items ?? []),
    ]) {
      if (typeof item.article_id === "number") allIds.push(item.article_id);
    }

    const articlesById = this.repo.getArticlesByIds(allIds);
    const classificationsById = new Map<number, ClassificationRecord | null>();
    for (const aid of articlesById.keys()) {
      classificationsById.set(aid, this.repo.getClassification(aid));
    }

    const enrichAndFilter = (
      items: Array<Record<string, unknown>>,
      tierNum: number
    ): Array<Record<string, unknown>> => {
      if (opts.tier_filter !== undefined && opts.tier_filter !== null && opts.tier_filter !== tierNum) {
        return [];
      }
      const out: Array<Record<string, unknown>> = [];
      for (const rawItem of items) {
        const item: Record<string, unknown> = { ...rawItem };
        const aid = typeof item.article_id === "number" ? item.article_id : null;
        const art = aid !== null ? articlesById.get(aid) : undefined;
        const clf = aid !== null ? classificationsById.get(aid) : null;

        item.article_title = art ? art.title : `Article #${aid}`;
        item.source_id = art ? art.source_id : "";
        item.source_name = art ? art.source_name : "Unknown";
        item.published_at = art ? art.published_at || art.fetched_at : "";
        item.source_url = item.source_url || (art?.original_url ?? "") || "";
        item.nlp_category = clf ? clf.category : "Other";
        item.nlp_sentiment = clf ? clf.sentiment_label : "neutral";
        item.nlp_assets = clf ? clf.assets_mentioned : [];

        if (
          opts.category_filter &&
          String(item.nlp_category).toLowerCase() !== opts.category_filter.toLowerCase()
        ) {
          continue;
        }
        if (opts.source_filter && item.source_id !== opts.source_filter) {
          continue;
        }
        if (opts.asset_filter) {
          const targetAsset = opts.asset_filter.toUpperCase();
          const assets = (item.nlp_assets as string[]).map((a) => a.toUpperCase());
          const inAssets = assets.includes(targetAsset);
          if (!inAssets) {
            const btcDir = (item.btc_impact as { direction?: string } | undefined)?.direction;
            const ethDir = (item.eth_impact as { direction?: string } | undefined)?.direction;
            if (targetAsset === "BTC" && (btcDir === "Bullish" || btcDir === "Bearish")) {
              // keep
            } else if (targetAsset === "ETH" && (ethDir === "Bullish" || ethDir === "Bearish")) {
              // keep
            } else {
              continue;
            }
          }
        }
        out.push(item);
      }
      return out;
    };

    const tier1 = enrichAndFilter((data.tier1_items ?? []) as unknown as Array<Record<string, unknown>>, 1);
    const tier2 = enrichAndFilter((data.tier2_items ?? []) as unknown as Array<Record<string, unknown>>, 2);
    const tier3 = enrichAndFilter((data.tier3_items ?? []) as unknown as Array<Record<string, unknown>>, 3);

    const sourcePairsMap = new Map<string, string>();
    for (const art of articlesById.values()) {
      sourcePairsMap.set(art.source_id, art.source_name);
    }
    const availableSources = Array.from(sourcePairsMap.entries()).sort((a, b) =>
      a[1].localeCompare(b[1])
    );

    const categorySet = new Set<string>();
    for (const clf of classificationsById.values()) {
      if (clf) categorySet.add(clf.category);
    }
    const availableCategories = Array.from(categorySet).sort();

    return {
      report,
      run,
      data,
      tier1_items: tier1,
      tier2_items: tier2,
      tier3_items: tier3,
      available_sources: availableSources,
      available_categories: availableCategories,
    };
  }

  // ------------------------------------------------------------------
  // System Diagnostics (`doctor`)
  // ------------------------------------------------------------------
  runDoctor(): {
    checks: Array<{ name: string; status: string; detail: string }>;
    sources: SourceDiagnostic[];
    config_summary: Record<string, string | number>;
  } {
    const checks: Array<{ name: string; status: string; detail: string }> = [];

    checks.push({
      name: "Node.js Runtime",
      status: "ok",
      detail: `Node.js ${process.version} (Express + EJS)`,
    });

    const envPath = path.join(BASE_DIR, ".env");
    const hasEnvFile = fs.existsSync(envPath);
    checks.push({
      name: "Environment (.env / Secrets)",
      status: hasEnvFile || this.hasGeminiKey ? "ok" : "warning",
      detail: hasEnvFile
        ? envPath
        : this.hasGeminiKey
          ? "Biến môi trường đã nạp từ hệ thống"
          : "Chưa tạo file .env (hoặc chưa cấu hình Secrets)",
    });

    if (this.hasGeminiKey) {
      checks.push({
        name: "Gemini AI Agent (@google/genai)",
        status: "ok",
        detail: `GEMINI_API_KEY đã sẵn sàng; model mặc định: ${this.defaultModel}`,
      });
    } else {
      checks.push({
        name: "Gemini AI Agent (@google/genai)",
        status: "warning",
        detail: `Chưa có GEMINI_API_KEY (model mặc định: ${this.defaultModel}). Bạn vẫn có thể chạy Dry-run hoặc Mock để kiểm thử không tốn API.`,
      });
    }

    const stats = this.repo.getDashboardStats();
    checks.push({
      name: "In-Memory Store",
      status: "ok",
      detail: `Bộ nhớ phiên chạy hiện tại (${stats.total_articles} bài viết, ${stats.total_reports} báo cáo)`,
    });

    const nlpEngine = this.settings.nlp_engine;
    if (nlpEngine === "webhook") {
      const ok = Boolean(this.settings.classifier_webhook_url);
      checks.push({
        name: "NLP Engine",
        status: ok ? "ok" : "warning",
        detail: ok ? `Webhook: ${this.settings.classifier_webhook_url}` : "Thiếu CLASSIFIER_WEBHOOK_URL",
      });
    } else {
      checks.push({
        name: "NLP Engine",
        status: "ok",
        detail: `Engine '${nlpEngine}' (chế độ nhẹ, phản hồi nhanh).`,
      });
    }

    const sources = this.getSources();
    const sourceDiagnostics: SourceDiagnostic[] = sources.map((src) => {
      let st = "ready";
      let note = `Sẵn sàng (${src.connector})`;
      if (!src.enabled) {
        st = "disabled";
        note = "Đang tắt trong config/sources.yaml";
      } else if (src.connector === "unsupported") {
        st = "unsupported";
        note = src.notes || "Chưa hỗ trợ API/RSS chính thức";
      } else if (!hasRequiredCredential(src)) {
        st = "missing_credentials";
        note = `Thiếu biến môi trường ${src.api_key_env}`;
      }
      return {
        id: src.id,
        name: src.name,
        group: src.group,
        connector: src.connector,
        enabled: src.enabled,
        api_key_env: src.api_key_env,
        status: st,
        note,
        notes: src.notes,
      };
    });

    const readySources = sourceDiagnostics.filter((s) => s.status === "ready").length;
    checks.push({
      name: "Data Sources (config/sources.yaml)",
      status: readySources > 0 ? "ok" : "warning",
      detail: `${readySources} nguồn sẵn sàng chạy ngay / ${sources.length} nguồn đã khai báo.`,
    });

    checks.push({
      name: "Server Bind",
      status: "ok",
      detail: `http://${this.settings.app_host}:${this.settings.app_port}`,
    });

    return {
      checks,
      sources: sourceDiagnostics,
      config_summary: maskedSettingsSummary({
        ...this.settings,
        gemini_model: this.defaultModel,
        gemini_api_key: resolveGeminiApiKey(this.settings),
      }),
    };
  }
}
