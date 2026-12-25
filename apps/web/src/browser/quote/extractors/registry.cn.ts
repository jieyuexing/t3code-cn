import { X_POST_QUOTE_EXTRACTOR_SCRIPT } from "@t3tools/shared/xPostQuoteScript.cn";

import {
  createFallbackPageQuote,
  finalizeExtractedPageQuote,
  normalizeQuotePageUrl,
  type ExtractedPageQuote,
  type PageExtractor,
  type RawPageExtractResult,
} from "../types.cn";
import { genericArticleExtractor } from "./genericArticleExtractor.cn";
import { xPostExtractor } from "./xPostExtractor.cn";

const SITE_EXTRACTORS: ReadonlyArray<PageExtractor> = [xPostExtractor];

export function createExtractorRegistry(
  customExtractors: ReadonlyArray<PageExtractor> = [],
): ReadonlyArray<PageExtractor> {
  return [...customExtractors, ...SITE_EXTRACTORS];
}

function readDocumentTitle(doc: Document, url: URL): string {
  const og = doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim();
  if (og) return og;
  const tw = doc.querySelector('meta[name="twitter:title"]')?.getAttribute("content")?.trim();
  if (tw) return tw;
  const docTitle = doc.title?.replace(/\s+/g, " ").trim();
  if (docTitle) return docTitle;
  return url.hostname || url.href;
}

function readDocumentSelection(doc: Document, override?: string | null): string {
  if (typeof override === "string") return override.trim();
  try {
    const view = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
    return view?.getSelection?.()?.toString().trim() ?? "";
  } catch {
    return "";
  }
}

export function extractPageQuoteFromDocument(
  doc: Document,
  locationHref: string,
  options?: {
    readonly selectionText?: string | null | undefined;
    readonly extractors?: ReadonlyArray<PageExtractor> | undefined;
  },
): ExtractedPageQuote {
  const normalizedUrl = normalizeQuotePageUrl(locationHref);
  if (normalizedUrl === null) {
    return createFallbackPageQuote(locationHref, doc.title);
  }
  const url = new URL(normalizedUrl);
  const pageTitle = readDocumentTitle(doc, url);

  // 1. 选区优先
  const selectionText = readDocumentSelection(doc, options?.selectionText);
  if (selectionText.length > 0) {
    return finalizeExtractedPageQuote(
      {
        kind: "selection",
        title: pageTitle,
        url: url.href,
        text: selectionText,
        source: "网页选区",
      },
      url.href,
      pageTitle,
    );
  }

  // 2. 站点专用提取器
  const extractors = options?.extractors ?? SITE_EXTRACTORS;
  for (const extractor of extractors) {
    if (!extractor.match(url)) continue;
    try {
      const raw = extractor.extract(doc, url);
      if (raw !== null) {
        return finalizeExtractedPageQuote(raw, url.href, pageTitle);
      }
    } catch (error) {
      if (extractor === xPostExtractor) return createFallbackPageQuote(url.href, pageTitle);
      throw error;
    }
  }

  // 3. 通用正文提取器
  const genericRaw: RawPageExtractResult | null = genericArticleExtractor.extract(doc, url);
  if (genericRaw !== null) {
    return finalizeExtractedPageQuote(genericRaw, url.href, pageTitle);
  }

  return createFallbackPageQuote(url.href, pageTitle);
}

/**
 * 把提取器注册表与通用正文提取器序列化为无外部依赖、只读的 IIFE 脚本，
 * 供 Electron `<webview>.executeJavaScript(...)` 在访客页面上下文中安全执行。
 */
export function buildPageQuoteScript(
  extractors: ReadonlyArray<PageExtractor> = SITE_EXTRACTORS,
): string {
  const serializedSiteExtractors = extractors
    .map((extractor) =>
      extractor === xPostExtractor
        ? X_POST_QUOTE_EXTRACTOR_SCRIPT
        : `{ id: ${JSON.stringify(extractor.id)}, match: ${extractor.match.toString()}, extract: ${extractor.extract.toString()} }`,
    )
    .join(",\n    ");

  return `(() => {
  const doc = document;
  let url;
  try {
    url = new URL(location.href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const cleanTitle = (value) => (value || "").replace(/\\s+/g, " ").trim();
  const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute("content");
  const twTitle = doc.querySelector('meta[name="twitter:title"]')?.getAttribute("content");
  const pageTitle = cleanTitle(ogTitle) || cleanTitle(twTitle) || cleanTitle(doc.title) || url.hostname || url.href;

  let selectionText = "";
  try {
    selectionText = (window.getSelection ? window.getSelection()?.toString() : "") || "";
  } catch {
    selectionText = "";
  }
  selectionText = selectionText.trim();
  if (selectionText.length > 0) {
    return {
      kind: "selection",
      title: pageTitle,
      url: url.href,
      text: selectionText,
      source: "网页选区",
    };
  }

  const siteExtractors = [
    ${serializedSiteExtractors}
  ];
  for (let i = 0; i < siteExtractors.length; i += 1) {
    const extractor = siteExtractors[i];
    if (!extractor) continue;
    try {
      if (extractor.match(url)) {
        const result = extractor.extract(doc, url);
        if (result) return result;
      }
    } catch {
      if (extractor.id === "x-post") return null;
    }
  }

  const genericExtract = ${genericArticleExtractor.extract.toString()};
  return genericExtract(doc, url);
})();`;
}
