/** Multi-layer deduplication engine backed by Repository. */

import { ArticleRecord, ArticleStatus, RawArticle } from "../database/models.ts";
import { Repository } from "../database/repository.ts";
import {
  buildFingerprints,
  cleanText,
  detectLanguage,
  normalizePublishedAt,
  normalizeTitle,
  normalizeUrl,
} from "./normalize.ts";

export interface DedupOutcome {
  new_articles: ArticleRecord[];
  duplicate_count: number;
  duplicate_reasons: Record<string, number>;
  reanalyze_articles: ArticleRecord[];
}

export class Deduplicator {
  private repo: Repository;

  constructor(repo: Repository) {
    this.repo = repo;
  }

  processBatch(
    rawArticles: RawArticle[],
    runId: string,
    opts?: { include_failed_retries?: boolean; max_retries?: number }
  ): DedupOutcome {
    const includeFailed = opts?.include_failed_retries ?? false;
    const maxRetries = opts?.max_retries ?? 2;

    const newArticles: ArticleRecord[] = [];
    let duplicateCount = 0;
    const duplicateReasons: Record<string, number> = {};

    const seenDedupKeys = new Set<string>();
    const seenUrlFps = new Set<string>();
    const seenTitleFps = new Set<string>();
    const seenContentFps = new Set<string>();

    for (const raw of rawArticles) {
      const title = cleanText(raw.title);
      if (!title) continue;

      const summary = cleanText(raw.summary);
      const content = cleanText(raw.content) || summary;
      const normTitle = normalizeTitle(title);
      if (!normTitle) continue;

      const normUrl = normalizeUrl(raw.url);
      const pubIso = normalizePublishedAt(raw.published_at);
      const lang = detectLanguage(`${title} ${summary.slice(0, 200)}`);

      const fps = buildFingerprints({
        source_id: raw.source_id,
        external_id: raw.external_id,
        normalized_url: normUrl,
        normalized_title: normTitle,
        summary,
        published_at: pubIso,
      });

      let inBatchReason: string | null = null;
      if (seenDedupKeys.has(fps.dedup_key)) {
        inBatchReason = "batch_dedup_key";
      } else if (fps.url_fingerprint && seenUrlFps.has(fps.url_fingerprint)) {
        inBatchReason = "batch_url_fingerprint";
      } else if (seenTitleFps.has(fps.title_fingerprint)) {
        inBatchReason = "batch_title_fingerprint";
      } else if (fps.content_fingerprint && seenContentFps.has(fps.content_fingerprint)) {
        inBatchReason = "batch_content_fingerprint";
      }

      if (inBatchReason) {
        duplicateCount += 1;
        duplicateReasons[inBatchReason] = (duplicateReasons[inBatchReason] ?? 0) + 1;
        continue;
      }

      const { existing, reason: dbReason } = this.repo.findExistingDuplicate(fps);
      if (existing) {
        this.repo.touchArticleChecked(existing.id, runId);
        duplicateCount += 1;
        const key = `db_${dbReason ?? "match"}`;
        duplicateReasons[key] = (duplicateReasons[key] ?? 0) + 1;
        continue;
      }

      seenDedupKeys.add(fps.dedup_key);
      if (fps.url_fingerprint) seenUrlFps.add(fps.url_fingerprint);
      seenTitleFps.add(fps.title_fingerprint);
      if (fps.content_fingerprint) seenContentFps.add(fps.content_fingerprint);

      const inserted = this.repo.insertArticle({
        source_id: raw.source_id,
        source_name: raw.source_name,
        source_type: raw.source_type,
        external_id: raw.external_id,
        dedup_key: fps.dedup_key,
        url_fingerprint: fps.url_fingerprint,
        title_fingerprint: fps.title_fingerprint,
        content_fingerprint: fps.content_fingerprint,
        original_url: raw.url,
        normalized_url: normUrl,
        title,
        normalized_title: normTitle,
        summary,
        content,
        author: cleanText(raw.author) || null,
        language: lang,
        published_at: pubIso,
        run_id: runId,
        status: ArticleStatus.CHECKED,
        raw_metadata: raw.raw_metadata,
      });
      newArticles.push(inserted);
    }

    const existingNewIds = new Set(newArticles.map((a) => a.id));
    const reanalyze = this.repo
      .listReanalyzeOrRetryArticles({ include_failed: includeFailed, max_retries: maxRetries })
      .filter((art) => !existingNewIds.has(art.id));

    return {
      new_articles: newArticles,
      duplicate_count: duplicateCount,
      duplicate_reasons: duplicateReasons,
      reanalyze_articles: reanalyze,
    };
  }
}
