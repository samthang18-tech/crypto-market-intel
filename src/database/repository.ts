/** In-memory data access repository replacing native SQLite for AI Studio Node.js runtime. */

import {
  ArticleAnalysisIndex,
  ArticleRecord,
  ArticleStatus,
  ClassificationRecord,
  ReportRecord,
  ScanRunRecord,
  ScanRunStatus,
  SourceResultSummary,
} from "./models.ts";

export function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

export interface ArticleListRow extends ArticleRecord {
  nlp_engine: string | null;
  nlp_model: string | null;
  nlp_category: string | null;
  nlp_sentiment_label: string | null;
  nlp_sentiment_score: number | null;
  nlp_confidence: number | null;
  nlp_relevance_score: number | null;
  nlp_spam_score: number | null;
  nlp_assets: string[];
  analysis_tier: number | null;
  analysis_info_nature: string | null;
  analysis_btc_direction: string | null;
  analysis_eth_direction: string | null;
  analysis_confidence: string | null;
  analysis_run_id: string | null;
}

export class Repository {
  private articles = new Map<number, ArticleRecord>();
  private nextArticleId = 1;

  private classifications = new Map<number, ClassificationRecord>();
  private scanRuns = new Map<string, ScanRunRecord>();

  private reports = new Map<number, ReportRecord>();
  private reportByRunId = new Map<string, number>();
  private nextReportId = 1;

  private articleAnalyses: ArticleAnalysisIndex[] = [];
  private nextAnalysisId = 1;

  // ------------------------------------------------------------------
  // Scan Runs
  // ------------------------------------------------------------------
  createScanRun(params: {
    run_id: string;
    trigger_source: string;
    mode: string;
    gemini_model: string;
    nlp_engine: string;
  }): ScanRunRecord {
    const record: ScanRunRecord = {
      id: params.run_id,
      trigger_source: params.trigger_source,
      mode: params.mode,
      status: ScanRunStatus.RUNNING,
      started_at: utcNowIso(),
      finished_at: null,
      sources_attempted: 0,
      sources_succeeded: 0,
      sources_failed: 0,
      articles_fetched: 0,
      articles_new: 0,
      articles_duplicate: 0,
      articles_filtered: 0,
      articles_analyzed: 0,
      articles_failed: 0,
      gemini_model: params.gemini_model,
      nlp_engine: params.nlp_engine,
      error_summary: null,
      source_results: [],
      progress_steps: [],
    };
    this.scanRuns.set(record.id, record);
    return record;
  }

  appendScanProgress(runId: string, step: string, detail: string, level = "info"): void {
    const run = this.scanRuns.get(runId);
    if (!run) return;
    run.progress_steps.push({
      timestamp: utcNowIso(),
      step,
      detail,
      level,
    });
  }

  updateScanRun(
    runId: string,
    fields: Partial<{
      status: string;
      finished_at: string | null;
      sources_attempted: number;
      sources_succeeded: number;
      sources_failed: number;
      articles_fetched: number;
      articles_new: number;
      articles_duplicate: number;
      articles_filtered: number;
      articles_analyzed: number;
      articles_failed: number;
      error_summary: string | null;
      source_results: SourceResultSummary[];
    }>
  ): ScanRunRecord | null {
    const run = this.scanRuns.get(runId);
    if (!run) return null;
    Object.assign(run, fields);
    return run;
  }

  getScanRun(runId: string): ScanRunRecord | null {
    return this.scanRuns.get(runId) ?? null;
  }

  listScanRuns(limit = 50): ScanRunRecord[] {
    return Array.from(this.scanRuns.values())
      .sort((a, b) => b.started_at.localeCompare(a.started_at))
      .slice(0, limit);
  }

  // ------------------------------------------------------------------
  // Articles & Multi-layer Deduplication Lookups
  // ------------------------------------------------------------------
  findExistingDuplicate(params: {
    dedup_key: string;
    url_fingerprint: string | null;
    title_fingerprint: string;
    content_fingerprint: string | null;
  }): { existing: ArticleRecord | null; reason: string | null } {
    for (const art of this.articles.values()) {
      if (art.dedup_key === params.dedup_key) {
        return { existing: art, reason: "dedup_key" };
      }
    }
    if (params.url_fingerprint) {
      for (const art of this.articles.values()) {
        if (art.url_fingerprint && art.url_fingerprint === params.url_fingerprint) {
          return { existing: art, reason: "url_fingerprint" };
        }
      }
    }
    if (params.title_fingerprint) {
      for (const art of this.articles.values()) {
        if (art.title_fingerprint === params.title_fingerprint) {
          return { existing: art, reason: "title_fingerprint" };
        }
      }
    }
    if (params.content_fingerprint) {
      for (const art of this.articles.values()) {
        if (art.content_fingerprint && art.content_fingerprint === params.content_fingerprint) {
          return { existing: art, reason: "content_fingerprint" };
        }
      }
    }
    return { existing: null, reason: null };
  }

  touchArticleChecked(articleId: number, runId: string): void {
    const art = this.articles.get(articleId);
    if (!art) return;
    art.checked_at = utcNowIso();
    art.last_run_id = runId;
  }

  insertArticle(params: {
    source_id: string;
    source_name: string;
    source_type: string;
    external_id: string | null;
    dedup_key: string;
    url_fingerprint: string | null;
    title_fingerprint: string;
    content_fingerprint: string | null;
    original_url: string | null;
    normalized_url: string | null;
    title: string;
    normalized_title: string;
    summary: string;
    content: string;
    author: string | null;
    language: string;
    published_at: string | null;
    run_id: string;
    status?: string;
    raw_metadata?: Record<string, unknown>;
  }): ArticleRecord {
    const now = utcNowIso();
    const record: ArticleRecord = {
      id: this.nextArticleId++,
      source_id: params.source_id,
      source_name: params.source_name,
      source_type: params.source_type,
      external_id: params.external_id,
      dedup_key: params.dedup_key,
      url_fingerprint: params.url_fingerprint,
      title_fingerprint: params.title_fingerprint,
      content_fingerprint: params.content_fingerprint,
      original_url: params.original_url,
      normalized_url: params.normalized_url,
      title: params.title,
      normalized_title: params.normalized_title,
      summary: params.summary,
      content: params.content,
      author: params.author,
      language: params.language,
      published_at: params.published_at,
      fetched_at: now,
      checked_at: now,
      first_run_id: params.run_id,
      last_run_id: params.run_id,
      status: params.status ?? ArticleStatus.DISCOVERED,
      filter_reason: null,
      retry_count: 0,
      last_error: null,
      manual_reanalyze: false,
      raw_metadata: params.raw_metadata ?? {},
    };
    this.articles.set(record.id, record);
    return record;
  }

  updateArticleStatus(
    articleId: number,
    status: string,
    opts?: {
      run_id?: string | null;
      filter_reason?: string | null;
      last_error?: string | null;
      increment_retry?: boolean;
      clear_manual_reanalyze?: boolean;
    }
  ): void {
    const art = this.articles.get(articleId);
    if (!art) return;
    art.status = status;
    art.checked_at = utcNowIso();
    if (opts?.run_id !== undefined && opts.run_id !== null) {
      art.last_run_id = opts.run_id;
    }
    if (opts?.filter_reason !== undefined && opts.filter_reason !== null) {
      art.filter_reason = opts.filter_reason;
    }
    if (opts?.last_error !== undefined && opts.last_error !== null) {
      art.last_error = opts.last_error;
    } else if (status === ArticleStatus.ANALYZED) {
      art.last_error = null;
    }
    if (opts?.increment_retry) {
      art.retry_count += 1;
    }
    if (opts?.clear_manual_reanalyze) {
      art.manual_reanalyze = false;
    }
  }

  markManualReanalyze(articleId: number, flag = true): boolean {
    const art = this.articles.get(articleId);
    if (!art) return false;
    art.manual_reanalyze = flag;
    return true;
  }

  listReanalyzeOrRetryArticles(opts?: {
    include_failed?: boolean;
    max_retries?: number;
  }): ArticleRecord[] {
    const includeFailed = opts?.include_failed ?? false;
    const maxRetries = opts?.max_retries ?? 2;
    return Array.from(this.articles.values())
      .filter((art) => {
        if (art.manual_reanalyze) return true;
        if (includeFailed && art.status === ArticleStatus.FAILED && art.retry_count <= maxRetries) {
          return true;
        }
        return false;
      })
      .sort((a, b) => b.fetched_at.localeCompare(a.fetched_at));
  }

  getArticle(articleId: number): ArticleRecord | null {
    return this.articles.get(articleId) ?? null;
  }

  getArticlesByIds(articleIds: number[]): Map<number, ArticleRecord> {
    const result = new Map<number, ArticleRecord>();
    for (const id of articleIds) {
      const art = this.articles.get(id);
      if (art) result.set(id, art);
    }
    return result;
  }

  listArticles(filters?: {
    run_id?: string | null;
    source_id?: string | null;
    status?: string | null;
    category?: string | null;
    asset?: string | null;
    limit?: number;
  }): ArticleListRow[] {
    const limit = filters?.limit ?? 100;
    const latestAnalysisByArticle = new Map<number, ArticleAnalysisIndex>();
    for (const aa of this.articleAnalyses) {
      const prev = latestAnalysisByArticle.get(aa.article_id);
      if (!prev || aa.id > prev.id) {
        latestAnalysisByArticle.set(aa.article_id, aa);
      }
    }

    const rows: ArticleListRow[] = [];
    for (const art of this.articles.values()) {
      const clf = this.classifications.get(art.id) ?? null;
      const aa = latestAnalysisByArticle.get(art.id) ?? null;

      if (filters?.run_id && art.first_run_id !== filters.run_id && art.last_run_id !== filters.run_id) {
        continue;
      }
      if (filters?.source_id && art.source_id !== filters.source_id) {
        continue;
      }
      if (filters?.status && art.status !== filters.status) {
        continue;
      }
      if (filters?.category && clf?.category !== filters.category) {
        continue;
      }
      if (filters?.asset) {
        const target = filters.asset.toUpperCase();
        if (!clf || !clf.assets_mentioned.some((a) => a.toUpperCase() === target)) {
          continue;
        }
      }

      rows.push({
        ...art,
        nlp_engine: clf?.engine ?? null,
        nlp_model: clf?.model_name ?? null,
        nlp_category: clf?.category ?? null,
        nlp_sentiment_label: clf?.sentiment_label ?? null,
        nlp_sentiment_score: clf?.sentiment_score ?? null,
        nlp_confidence: clf?.confidence ?? null,
        nlp_relevance_score: clf?.relevance_score ?? null,
        nlp_spam_score: clf?.spam_score ?? null,
        nlp_assets: clf?.assets_mentioned ?? [],
        analysis_tier: aa?.tier ?? null,
        analysis_info_nature: aa?.info_nature ?? null,
        analysis_btc_direction: aa?.btc_direction ?? null,
        analysis_eth_direction: aa?.eth_direction ?? null,
        analysis_confidence: aa?.confidence ?? null,
        analysis_run_id: aa?.run_id ?? null,
      });
    }

    rows.sort((a, b) => {
      const cmp = b.fetched_at.localeCompare(a.fetched_at);
      return cmp !== 0 ? cmp : b.id - a.id;
    });
    return rows.slice(0, limit);
  }

  // ------------------------------------------------------------------
  // Classifications
  // ------------------------------------------------------------------
  upsertClassification(record: ClassificationRecord): void {
    this.classifications.set(record.article_id, record);
  }

  getClassification(articleId: number): ClassificationRecord | null {
    return this.classifications.get(articleId) ?? null;
  }

  // ------------------------------------------------------------------
  // Reports & Article Analyses
  // ------------------------------------------------------------------
  saveReport(params: {
    run_id: string;
    model_used: string;
    mode: string;
    article_count: number;
    report_data: Record<string, unknown>;
    markdown_path?: string | null;
  }): ReportRecord {
    const now = utcNowIso();
    const record: ReportRecord = {
      id: this.nextReportId++,
      run_id: params.run_id,
      created_at: now,
      model_used: params.model_used,
      mode: params.mode,
      article_count: params.article_count,
      executive_summary: String(params.report_data.executive_summary ?? ""),
      report_data: params.report_data,
      markdown_path: params.markdown_path ?? null,
    };
    this.reports.set(record.id, record);
    this.reportByRunId.set(record.run_id, record.id);

    const tier1 = Array.isArray(params.report_data.tier1_items)
      ? (params.report_data.tier1_items as Array<Record<string, unknown>>)
      : [];
    const tier2 = Array.isArray(params.report_data.tier2_items)
      ? (params.report_data.tier2_items as Array<Record<string, unknown>>)
      : [];
    const tier3 = Array.isArray(params.report_data.tier3_items)
      ? (params.report_data.tier3_items as Array<Record<string, unknown>>)
      : [];

    for (const item of [...tier1, ...tier2]) {
      const artId = item.article_id;
      if (typeof artId !== "number") continue;
      const btcImpact = (item.btc_impact as Record<string, unknown> | undefined) ?? {};
      const ethImpact = (item.eth_impact as Record<string, unknown> | undefined) ?? {};
      this.articleAnalyses.push({
        id: this.nextAnalysisId++,
        report_id: record.id,
        run_id: record.run_id,
        report_created_at: record.created_at,
        model_used: record.model_used,
        mode: record.mode,
        article_id: artId,
        tier: Number(item.tier ?? 2),
        info_nature: String(item.info_nature ?? "type_1_short_term_noise"),
        btc_direction: String(btcImpact.direction ?? "Neutral/Mixed"),
        eth_direction: String(ethImpact.direction ?? "Neutral/Mixed"),
        confidence: String(btcImpact.confidence ?? "Low"),
        detail: item,
      });
    }

    for (const item of tier3) {
      const artId = item.article_id;
      if (typeof artId !== "number") continue;
      this.articleAnalyses.push({
        id: this.nextAnalysisId++,
        report_id: record.id,
        run_id: record.run_id,
        report_created_at: record.created_at,
        model_used: record.model_used,
        mode: record.mode,
        article_id: artId,
        tier: 3,
        info_nature: "type_1_short_term_noise",
        btc_direction: "Neutral/Mixed",
        eth_direction: "Neutral/Mixed",
        confidence: "Low",
        detail: item,
      });
    }

    return record;
  }

  getReportByRunId(runId: string): ReportRecord | null {
    const id = this.reportByRunId.get(runId);
    return id !== undefined ? this.reports.get(id) ?? null : null;
  }

  getLatestReport(): ReportRecord | null {
    const all = this.listReports(1);
    return all[0] ?? null;
  }

  listReports(limit = 30): ReportRecord[] {
    return Array.from(this.reports.values())
      .sort((a, b) => {
        const cmp = b.created_at.localeCompare(a.created_at);
        return cmp !== 0 ? cmp : b.id - a.id;
      })
      .slice(0, limit);
  }

  getArticleDetail(articleId: number): {
    article: ArticleRecord;
    classification: ClassificationRecord | null;
    analysis: ArticleAnalysisIndex | null;
  } | null {
    const article = this.getArticle(articleId);
    if (!article) return null;
    const classification = this.getClassification(articleId);
    let latestAnalysis: ArticleAnalysisIndex | null = null;
    for (const aa of this.articleAnalyses) {
      if (aa.article_id === articleId && (!latestAnalysis || aa.id > latestAnalysis.id)) {
        latestAnalysis = aa;
      }
    }
    return {
      article,
      classification,
      analysis: latestAnalysis,
    };
  }

  // ------------------------------------------------------------------
  // Dashboard Aggregations
  // ------------------------------------------------------------------
  getDashboardStats(): {
    total_articles: number;
    status_counts: Record<string, number>;
    total_runs: number;
    total_reports: number;
    latest_run: ScanRunRecord | null;
  } {
    const statusCounts: Record<string, number> = {};
    for (const art of this.articles.values()) {
      statusCounts[art.status] = (statusCounts[art.status] ?? 0) + 1;
    }
    const latestRun = this.listScanRuns(1)[0] ?? null;
    return {
      total_articles: this.articles.size,
      status_counts: statusCounts,
      total_runs: this.scanRuns.size,
      total_reports: this.reports.size,
      latest_run: latestRun,
    };
  }
}
