import { buildPageQuoteScript } from "./extractors/registry.cn";
import {
  createFallbackPageQuote,
  finalizeExtractedPageQuote,
  normalizeQuotePageUrl,
  type ExtractedPageQuote,
  type PageQuoteKind,
  type RawPageExtractResult,
} from "./types.cn";

const DEFAULT_EXTRACT_TIMEOUT_MS = 3000;
const VALID_KINDS = new Set<PageQuoteKind>(["selection", "x-post", "article", "fallback"]);

export interface PreviewWebviewElement {
  getWebContentsId?: () => number;
  executeJavaScript?: (code: string, userGesture?: boolean) => Promise<unknown>;
}

export interface ReadPreviewPageQuoteInput {
  readonly url: string;
  readonly title?: string | null | undefined;
  readonly runtimeTabId?: string | null | undefined;
  readonly tabId?: string | null | undefined;
  readonly timeoutMs?: number | undefined;
  readonly doc?: Pick<Document, "querySelector"> | null | undefined;
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export function findPreviewWebviewElement(
  doc: Pick<Document, "querySelector"> | null | undefined,
  runtimeTabId?: string | null,
  tabId?: string | null,
): PreviewWebviewElement | null {
  if (!doc || typeof doc.querySelector !== "function") return null;
  if (runtimeTabId) {
    const byRuntime = doc.querySelector(
      `webview[data-preview-tab="${escapeAttributeValue(runtimeTabId)}"]`,
    );
    if (byRuntime) return byRuntime as unknown as PreviewWebviewElement;
  }
  if (tabId) {
    const byServerTab = doc.querySelector(
      `webview[data-preview-server-tab="${escapeAttributeValue(tabId)}"]`,
    );
    if (byServerTab) return byServerTab as unknown as PreviewWebviewElement;
  }
  return null;
}

function parseRawExtractResult(value: unknown, fallbackUrl: string): RawPageExtractResult | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== "string" || !VALID_KINDS.has(kind as PageQuoteKind)) return null;
  const text = typeof record.text === "string" ? record.text : "";
  if (!text.trim()) return null;

  return {
    kind: kind as PageQuoteKind,
    title: typeof record.title === "string" ? record.title : "",
    url:
      typeof record.url === "string"
        ? (normalizeQuotePageUrl(record.url) ?? fallbackUrl)
        : fallbackUrl,
    text,
    source: typeof record.source === "string" ? record.source : "",
    truncated: record.truncated === true,
    partial: record.partial === true,
    translated: record.translated === true,
    fallback: record.fallback === true,
    ...(typeof record.notice === "string" ? { notice: record.notice } : {}),
  };
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("page-quote-timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * 从当前标签对应的桌面 `<webview>` 只读提取引文；
 * 非桌面端、无 webview、超时或脚本异常时，优雅降级为「仅网页链接」，绝不抛错中断操作。
 */
export async function readPreviewPageQuote(
  input: ReadPreviewPageQuoteInput,
): Promise<ExtractedPageQuote> {
  const safeUrl = normalizeQuotePageUrl(input.url) ?? input.url;
  const doc =
    input.doc === undefined ? (typeof document !== "undefined" ? document : null) : input.doc;
  const webview = findPreviewWebviewElement(doc, input.runtimeTabId, input.tabId);
  if (!webview || typeof webview.executeJavaScript !== "function") {
    return createFallbackPageQuote(safeUrl, input.title);
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_EXTRACT_TIMEOUT_MS;
  try {
    const raw = await runWithTimeout(
      webview.executeJavaScript(buildPageQuoteScript(), false),
      timeoutMs,
    );
    const parsed = parseRawExtractResult(raw, safeUrl);
    if (!parsed) {
      return createFallbackPageQuote(safeUrl, input.title);
    }
    return finalizeExtractedPageQuote(parsed, safeUrl, input.title);
  } catch {
    return createFallbackPageQuote(safeUrl, input.title);
  }
}
