/** Domain types and lifecycle status constants for intelligence records. */

export const ArticleStatus = {
  DISCOVERED: "discovered",
  CHECKED: "checked",
  CLASSIFIED: "classified",
  FILTERED_OUT: "filtered_out",
  ANALYZED: "analyzed",
  FAILED: "failed",
} as const;

export type ArticleStatusValue = (typeof ArticleStatus)[keyof typeof ArticleStatus];

export const ScanRunStatus = {
  RUNNING: "running",
  COMPLETED: "completed",
  PARTIAL_ERROR: "partial_error",
  NO_NEW_ARTICLES: "no_new_articles",
  DRY_RUN_DONE: "dry_run_done",
  FAILED: "failed",
} as const;

export type ScanRunStatusValue = (typeof ScanRunStatus)[keyof typeof ScanRunStatus];

export interface RawArticle {
  source_id: string;
  source_name: string;
  source_type: string;
  title: string;
  url: string | null;
  external_id: string | null;
  summary: string;
  content: string;
  author: string | null;
  published_at: string | null;
  raw_metadata: Record<string, unknown>;
}

export interface ArticleRecord {
  id: number;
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
  fetched_at: string;
  checked_at: string;
  first_run_id: string;
  last_run_id: string;
  status: string;
  filter_reason: string | null;
  retry_count: number;
  last_error: string | null;
  manual_reanalyze: boolean;
  raw_metadata: Record<string, unknown>;
}

export interface ClassificationRecord {
  article_id: number;
  run_id: string;
  engine: string;
  model_name: string;
  category: string;
  secondary_categories: string[];
  sentiment_label: string;
  sentiment_score: number;
  confidence: number;
  relevance_score: number;
  spam_score: number;
  assets_mentioned: string[];
  created_at: string;
}

export interface ProgressStep {
  timestamp: string;
  step: string;
  detail: string;
  level: string;
}

export interface SourceResultSummary {
  source_id: string;
  source_name: string;
  connector: string;
  status: string;
  fetched_count: number;
  error: string | null;
  message: string;
  duration_ms: number;
}

export interface ScanRunRecord {
  id: string;
  trigger_source: string;
  mode: string;
  status: string;
  started_at: string;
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
  gemini_model: string;
  nlp_engine: string;
  error_summary: string | null;
  source_results: SourceResultSummary[];
  progress_steps: ProgressStep[];
}

export interface ReportRecord {
  id: number;
  run_id: string;
  created_at: string;
  model_used: string;
  mode: string;
  article_count: number;
  executive_summary: string;
  report_data: Record<string, unknown>;
  markdown_path: string | null;
}

export interface ArticleAnalysisIndex {
  id: number;
  report_id: number;
  run_id: string;
  report_created_at: string;
  model_used: string;
  mode: string;
  article_id: number;
  tier: number;
  info_nature: string;
  btc_direction: string;
  eth_direction: string;
  confidence: string;
  detail: Record<string, unknown>;
}
