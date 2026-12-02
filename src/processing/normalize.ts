/** URL normalization, text cleanup, language detection, and fingerprinting. */

import crypto from "node:crypto";

const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "twclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "ref_url",
  "referrer",
  "source",
  "src",
  "campaign",
  "s",
  "t",
  "share",
  "taid",
  "via",
  "si",
  "feature",
  "mkt_tok",
  "yclid",
  "vero_id",
  "hsctatracking",
  "_hsenc",
  "_hsmi",
  "guccounter",
  "guce_referrer",
  "guce_referrer_sig",
]);

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

const VIETNAMESE_DIACRITIC_RE =
  /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

function unescapeHtml(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return HTML_ENTITY_MAP[entity.toLowerCase()] ?? match;
  });
}

export function cleanText(text: string | null | undefined): string {
  if (!text) return "";
  const unescaped = unescapeHtml(String(text));
  const stripped = unescaped.replace(/<[^>]+>/g, " ");
  const normalized = stripped.normalize("NFKC");
  return normalized.replace(/\s+/g, " ").trim();
}

export function normalizeTitle(title: string | null | undefined): string {
  const cleaned = cleanText(title).toLowerCase();
  const noPunct = cleaned.replace(/[^\p{L}\p{N}\s_]/gu, " ");
  return noPunct.replace(/\s+/g, " ").trim();
}

export function normalizeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const raw = url.trim();
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (!parsed.hostname) return null;

  let scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (scheme === "http") scheme = "https";

  let host = parsed.hostname.toLowerCase();
  if (host.startsWith("www.")) {
    host = host.slice(4);
  }

  let netloc = host;
  if (
    parsed.port &&
    !((scheme === "https" && parsed.port === "443") || (scheme === "http" && parsed.port === "80"))
  ) {
    netloc = `${host}:${parsed.port}`;
  }

  let pathname = (parsed.pathname || "/").replace(/\/{2,}/g, "/");
  if (pathname !== "/" && pathname.endsWith("/")) {
    pathname = pathname.replace(/\/+$/, "");
  }
  if (pathname === "/") {
    pathname = "";
  }

  const kept: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!value) continue;
    const lowerKey = key.toLowerCase();
    if (
      lowerKey.startsWith("utm_") ||
      lowerKey.startsWith("ga_") ||
      TRACKING_QUERY_PARAMS.has(lowerKey)
    ) {
      continue;
    }
    kept.push([key, value]);
  }
  kept.sort((a, b) => {
    const kCmp = a[0].toLowerCase().localeCompare(b[0].toLowerCase());
    return kCmp !== 0 ? kCmp : a[1].localeCompare(b[1]);
  });

  const search = new URLSearchParams(kept).toString();
  return `${scheme}://${netloc}${pathname}${search ? `?${search}` : ""}`;
}

export function normalizePublishedAt(rawValue: string | null | undefined): string | null {
  if (!rawValue) return null;
  const val = String(rawValue).trim();
  if (!val) return null;
  const parsed = new Date(val);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

export function detectLanguage(text: string): string {
  const sample = (text || "").trim();
  if (!sample) return "unknown";
  if (VIETNAMESE_DIACRITIC_RE.test(sample)) return "vi";
  let asciiLetters = 0;
  let totalLetters = 0;
  for (const ch of sample) {
    if (/\p{L}/u.test(ch)) {
      totalLetters += 1;
      if (ch.charCodeAt(0) < 128) asciiLetters += 1;
    }
  }
  if (totalLetters === 0) return "unknown";
  if (asciiLetters / totalLetters >= 0.85) return "en";
  return "other";
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf-8").digest("hex");
}

export function buildFingerprints(params: {
  source_id: string;
  external_id: string | null;
  normalized_url: string | null;
  normalized_title: string;
  summary: string;
  published_at: string | null;
}): {
  dedup_key: string;
  url_fingerprint: string | null;
  title_fingerprint: string;
  content_fingerprint: string | null;
} {
  const ext = (params.external_id ?? "").trim();
  const urlFp = params.normalized_url ? sha256Hex(params.normalized_url) : null;
  const titleFp = sha256Hex(params.normalized_title);

  const cleanSummaryPrefix = normalizeTitle(params.summary).slice(0, 240);
  const contentSeed = `${params.normalized_title}|${cleanSummaryPrefix}`.replace(/^\|+|\|+$/g, "");
  const contentFp = contentSeed ? sha256Hex(contentSeed) : null;

  const pubBucket = (params.published_at ?? "").slice(0, 10);
  let dedupKey: string;
  if (ext) {
    dedupKey = `ext:${params.source_id}:${sha256Hex(ext).slice(0, 32)}`;
  } else if (urlFp) {
    dedupKey = `url:${urlFp.slice(0, 40)}`;
  } else {
    const fallbackSeed = `${params.source_id}|${params.normalized_title}|${pubBucket}`;
    dedupKey = `title:${sha256Hex(fallbackSeed).slice(0, 40)}`;
  }

  return {
    dedup_key: dedupKey,
    url_fingerprint: urlFp,
    title_fingerprint: titleFp,
    content_fingerprint: contentFp,
  };
}
