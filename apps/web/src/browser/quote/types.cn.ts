import { msg, type M } from "gt-react";
import { QUOTE_TITLE_MAX_CHARS } from "@t3tools/shared/composerQuote";

export const PAGE_QUOTE_MAX_TEXT_CHARS = 8000;
const PAGE_QUOTE_MAX_TITLE_CHARS = QUOTE_TITLE_MAX_CHARS;
const PAGE_QUOTE_TRUNCATED_SUFFIX = "\n\n[正文已截断]";
const PAGE_QUOTE_TRUNCATED_NOTICE = "正文已截断";
export const PAGE_QUOTE_FALLBACK_SOURCE = "仅网页链接（未能读取正文）";
const PAGE_QUOTE_FALLBACK_NOTICE = "未能读取页面正文，已回退为仅引用网页链接";

export type PageQuoteKind = "selection" | "x-post" | "article" | "fallback";

export interface RawPageExtractResult {
  readonly kind: PageQuoteKind;
  readonly title: string;
  readonly url: string;
  readonly text: string;
  readonly source: string;
  readonly truncated?: boolean | undefined;
  readonly partial?: boolean | undefined;
  readonly translated?: boolean | undefined;
  readonly fallback?: boolean | undefined;
  readonly notice?: string | undefined;
}

export interface ExtractedPageQuote {
  readonly kind: PageQuoteKind;
  readonly title: string;
  readonly url: string;
  readonly text: string;
  readonly source: string;
  readonly truncated: boolean;
  readonly partial: boolean;
  readonly translated: boolean;
  readonly fallback: boolean;
  readonly notice?: string | undefined;
}

export interface PageExtractor {
  readonly id: string;
  readonly match: (url: URL) => boolean;
  readonly extract: (doc: Document, url: URL) => RawPageExtractResult | null;
}

export function normalizeQuotePageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function clipUtf16(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  const code = value.charCodeAt(maxChars - 1);
  return value.slice(0, code >= 0xd800 && code <= 0xdbff ? maxChars - 1 : maxChars);
}

function clipQuoteText(
  value: string,
  maxChars = PAGE_QUOTE_MAX_TEXT_CHARS,
): { readonly text: string; readonly truncated: boolean } {
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (normalized.length <= maxChars) {
    return { text: normalized, truncated: false };
  }
  const budget = Math.max(0, maxChars - PAGE_QUOTE_TRUNCATED_SUFFIX.length);
  const head = clipUtf16(normalized, budget).replace(/\s+$/u, "");
  return {
    text: `${head}${PAGE_QUOTE_TRUNCATED_SUFFIX}`,
    truncated: true,
  };
}

function fallbackTitleFromUrl(url: string, title?: string | null): string {
  const cleanTitle = title?.replace(/\s+/g, " ").trim();
  if (cleanTitle) return clipUtf16(cleanTitle, PAGE_QUOTE_MAX_TITLE_CHARS);
  try {
    return clipUtf16(new URL(url).hostname || url, PAGE_QUOTE_MAX_TITLE_CHARS);
  } catch {
    return clipUtf16(url, PAGE_QUOTE_MAX_TITLE_CHARS);
  }
}

export function createFallbackPageQuote(
  url: string,
  title?: string | null,
  notice = PAGE_QUOTE_FALLBACK_NOTICE,
): ExtractedPageQuote {
  return {
    kind: "fallback",
    title: fallbackTitleFromUrl(url, title),
    url,
    text: url,
    source: PAGE_QUOTE_FALLBACK_SOURCE,
    truncated: false,
    partial: false,
    translated: false,
    fallback: true,
    notice,
  };
}

export function finalizeExtractedPageQuote(
  raw: RawPageExtractResult,
  fallbackUrl: string,
  fallbackTitle?: string | null,
): ExtractedPageQuote {
  const safeUrl = normalizeQuotePageUrl(raw.url) ?? fallbackUrl;
  const safeTitle = fallbackTitleFromUrl(safeUrl, raw.title || fallbackTitle);
  const rawText = raw.text.trim();
  const clipped = clipQuoteText(rawText || safeUrl, PAGE_QUOTE_MAX_TEXT_CHARS);
  const truncated = raw.truncated === true || clipped.truncated;
  const notices = [raw.notice?.trim(), truncated ? PAGE_QUOTE_TRUNCATED_NOTICE : undefined].filter(
    (entry): entry is string => Boolean(entry),
  );
  const uniqueNotices = [...new Set(notices)];

  return {
    kind: raw.kind,
    title: safeTitle,
    url: safeUrl,
    text: clipped.text,
    source: raw.source.trim() || "网页正文",
    truncated,
    partial: raw.partial === true,
    translated: raw.translated === true,
    fallback: raw.fallback === true,
    ...(uniqueNotices.length > 0 ? { notice: uniqueNotices.join(" · ") } : {}),
  };
}

const quoteNotices = new Map([
  [
    "未定位到单条帖子，请点进帖子详情页或先划选文字",
    msg("Could not find a single post. Open the post or select text first."),
  ],
  [PAGE_QUOTE_TRUNCATED_NOTICE, msg("Page text truncated")],
  [PAGE_QUOTE_FALLBACK_NOTICE, msg("Could not read page text. Quoted the link only.")],
  ["未检测到网页正文，已回退为仅引用链接", msg("No page text found. Quoted the link only.")],
]);

export function pageQuoteNotice(notice: string, resolve: M): string {
  return notice
    .split(" · ")
    .map((part) => resolve(quoteNotices.get(part) ?? part))
    .join(" · ");
}
