/** Express HTML & JSON API routes backed by the shared IntelligenceService. */

import express, { Request, Response, Router } from "express";
import { VALID_CATEGORIES } from "../processing/classifier.ts";
import { IntelligenceService } from "../reporting/service.ts";

function queryStr(val: unknown): string {
  if (typeof val === "string") return val;
  if (Array.isArray(val) && typeof val[0] === "string") return val[0];
  return "";
}

export function createRouter(service: IntelligenceService): Router {
  const router = express.Router();

  // ------------------------------------------------------------------
  // HTML Views
  // ------------------------------------------------------------------
  router.get("/", (_req: Request, res: Response) => {
    const stats = service.repo.getDashboardStats();
    const diag = service.runDoctor();
    const sources = diag.sources;
    const enabledCount = sources.filter((s) => s.enabled).length;
    const disabledCount = sources.length - enabledCount;
    const readyCount = sources.filter((s) => s.status === "ready").length;
    const latestReport = service.repo.getLatestReport();

    res.render("dashboard", {
      title: "Dashboard — Local Crypto Market Intelligence",
      active_nav: "dashboard",
      stats,
      latest_run: stats.latest_run,
      latest_report: latestReport,
      sources,
      enabled_count: enabledCount,
      disabled_count: disabledCount,
      ready_count: readyCount,
      has_gemini_key: service.hasGeminiKey,
      gemini_model: service.defaultModel,
      available_models: service.availableModels,
      nlp_engine: service.settings.nlp_engine,
      active_run_id: service.active_run_id,
    });
  });

  const renderReportPage = (req: Request, res: Response, runIdParam?: string) => {
    const runId = runIdParam || queryStr(req.query.run_id) || null;
    const tier = queryStr(req.query.tier);
    const category = queryStr(req.query.category);
    const asset = queryStr(req.query.asset);
    const sourceId = queryStr(req.query.source_id);

    let tierInt: number | null = null;
    if (tier && /^[123]$/.test(tier)) {
      tierInt = Number.parseInt(tier, 10);
    }

    const allReports = service.repo.listReports(40);
    const enriched = service.getEnrichedReport({
      run_id: runId,
      tier_filter: tierInt,
      category_filter: category || null,
      asset_filter: asset || null,
      source_filter: sourceId || null,
    });

    res.render("report", {
      title: "Báo Cáo Thị Trường — Local Crypto Market Intelligence",
      active_nav: "reports",
      enriched,
      all_reports: allReports,
      requested_run_id: runId,
      has_gemini_key: service.hasGeminiKey,
      gemini_model: service.defaultModel,
      available_models: service.availableModels,
      filters: {
        tier,
        category,
        asset,
        source_id: sourceId,
      },
    });
  };

  router.get("/reports", (req: Request, res: Response) => {
    renderReportPage(req, res);
  });

  router.get("/reports/:runId", (req: Request, res: Response) => {
    renderReportPage(req, res, String(req.params.runId));
  });

  router.get("/history", (_req: Request, res: Response) => {
    const runs = service.repo.listScanRuns(50);
    const reportRunIds = new Set(service.repo.listReports(100).map((r) => r.run_id));
    res.render("history", {
      title: "Lịch Sử Quét — Local Crypto Market Intelligence",
      active_nav: "history",
      runs,
      report_run_ids: reportRunIds,
    });
  });

  router.get("/articles", (req: Request, res: Response) => {
    const runId = queryStr(req.query.run_id);
    const sourceId = queryStr(req.query.source_id);
    const status = queryStr(req.query.status);
    const category = queryStr(req.query.category);
    const asset = queryStr(req.query.asset);

    const articles = service.repo.listArticles({
      run_id: runId || null,
      source_id: sourceId || null,
      status: status || null,
      category: category || null,
      asset: asset || null,
      limit: 120,
    });
    const runs = service.repo.listScanRuns(30);
    const sources = service.getSources();

    res.render("articles", {
      title: "Kho Bài Viết — Local Crypto Market Intelligence",
      active_nav: "articles",
      articles,
      runs,
      sources,
      categories: VALID_CATEGORIES,
      filters: {
        run_id: runId,
        source_id: sourceId,
        status,
        category,
        asset,
      },
    });
  });

  router.get("/articles/:articleId", (req: Request, res: Response) => {
    const articleId = Number.parseInt(String(req.params.articleId), 10);
    if (!Number.isFinite(articleId)) {
      res.status(404).send("Không tìm thấy bài viết.");
      return;
    }
    const detail = service.repo.getArticleDetail(articleId);
    if (!detail) {
      res.status(404).send("Không tìm thấy bài viết.");
      return;
    }
    res.render("article_detail", {
      title: `Chi Tiết Bài Viết #${detail.article.id} — Local Crypto Market Intelligence`,
      active_nav: "articles",
      article: detail.article,
      classification: detail.classification,
      analysis: detail.analysis,
    });
  });

  router.get("/config", (_req: Request, res: Response) => {
    const diag = service.runDoctor();
    res.render("config", {
      title: "Cấu Hình & Chẩn Đoán — Local Crypto Market Intelligence",
      active_nav: "config",
      checks: diag.checks,
      sources: diag.sources,
      config_summary: diag.config_summary,
    });
  });

  // ------------------------------------------------------------------
  // JSON APIs
  // ------------------------------------------------------------------
  router.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      status: "ok",
      active_run_id: service.active_run_id,
      has_gemini_key: service.hasGeminiKey,
      default_model: service.defaultModel,
    });
  });

  router.post("/api/scans", (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      dry_run?: boolean;
      mock?: boolean;
      retry_failed?: boolean;
      source_ids?: string[] | null;
      model?: string | null;
    };
    const sourceFilter =
      Array.isArray(body.source_ids) && body.source_ids.length > 0
        ? new Set(body.source_ids.map(String))
        : null;

    const { runId, error } = service.startBackgroundScan({
      trigger_source: "web",
      dry_run: Boolean(body.dry_run),
      mock_ai: Boolean(body.mock),
      retry_failed: Boolean(body.retry_failed),
      source_ids: sourceFilter,
      model: body.model ?? null,
    });

    if (error) {
      res.status(409).json({ ok: false, error });
      return;
    }
    res.status(202).json({ ok: true, run_id: runId });
  });

  router.get("/api/scans/:runId", (req: Request, res: Response) => {
    const runId = String(req.params.runId);
    const run = service.repo.getScanRun(runId);
    if (!run) {
      res.status(404).json({ detail: "Không tìm thấy lượt quét." });
      return;
    }
    const report = service.repo.getReportByRunId(runId);
    res.json({
      id: run.id,
      status: run.status,
      mode: run.mode,
      trigger_source: run.trigger_source,
      started_at: run.started_at,
      finished_at: run.finished_at,
      sources_attempted: run.sources_attempted,
      sources_succeeded: run.sources_succeeded,
      sources_failed: run.sources_failed,
      articles_fetched: run.articles_fetched,
      articles_new: run.articles_new,
      articles_duplicate: run.articles_duplicate,
      articles_filtered: run.articles_filtered,
      articles_analyzed: run.articles_analyzed,
      articles_failed: run.articles_failed,
      error_summary: run.error_summary,
      source_results: run.source_results,
      progress_steps: run.progress_steps,
      has_report: report !== null,
      report_url: report ? `/reports/${run.id}` : null,
    });
  });

  /** Trigger live Gemini AI Agent structured report on already-collected articles. */
  router.post("/api/agent/analyze", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { run_id?: string | null; model?: string | null };
    try {
      const outcome = await service.runAgentReportOnExisting({
        run_id: body.run_id ?? null,
        model: body.model ?? null,
      });
      res.json({
        ok: true,
        run_id: outcome.runId,
        report_url: outcome.reportUrl,
        model_used: outcome.modelUsed,
        article_count: outcome.articleCount,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  /** Ask the Gemini AI Market Agent to analyze the collected market information. */
  router.post("/api/agent/brief", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      question?: string;
      run_id?: string | null;
      model?: string | null;
    };
    const question =
      (body.question ?? "").trim() ||
      "Tổng hợp những động lực quan trọng nhất tác động đến BTC, ETH và vĩ mô từ lô tin mới nhất, tách rõ tin ngắn hạn (Loại 1) và cấu trúc (Loại 2).";
    try {
      const result = await service.askMarketAgent({
        question,
        run_id: body.run_id ?? null,
        model: body.model ?? null,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.post("/api/articles/:articleId/reanalyze", (req: Request, res: Response) => {
    const articleId = Number.parseInt(String(req.params.articleId), 10);
    const art = Number.isFinite(articleId) ? service.repo.getArticle(articleId) : null;
    if (!art) {
      res.status(404).send("Không tìm thấy bài viết.");
      return;
    }
    service.repo.markManualReanalyze(articleId, !art.manual_reanalyze);
    res.redirect(303, `/articles/${articleId}`);
  });

  return router;
}
