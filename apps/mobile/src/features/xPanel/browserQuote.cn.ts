import { msg } from "gt-react-native";
import {
  COMPOSER_CONTEXT_LABEL_MAX_CHARS,
  COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS,
  COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS,
  ComposerContextId,
  type ReviewCommentContextRecord,
} from "@t3tools/contracts/composerContext";
import { quoteSectionId } from "@t3tools/shared/composerQuote";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import { createXPostExtractor } from "@t3tools/shared/xPostQuote.cn";

/** 与桌面 `browserMode.logic.cn.ts` 的 BROWSER_AI_PRESETS 同一组提示词。 */
export const BROWSER_AI_PRESETS = [
  {
    id: "summarize",
    label: msg("Summarize page"),
    prompt: "请用中文总结上面引用的网页：先一句话结论，再列 3–5 条要点。",
    needsSelection: false,
  },
  {
    id: "translate",
    label: msg("Translate to Chinese"),
    prompt: "请把上面引用的网页内容翻译成通顺的简体中文，保留原有段落和列表结构。",
    needsSelection: false,
  },
  {
    id: "explain",
    label: msg("Explain selected text"),
    prompt: "请用中文解释上面引用的这段文字：它在说什么、涉及哪些概念、有什么需要注意的地方。",
    needsSelection: true,
  },
  {
    id: "todos",
    label: msg("Extract key points and to-dos"),
    prompt: "请从上面引用的网页里提炼关键要点，并列出可执行的待办（每条写清谁、做什么）。",
    needsSelection: false,
  },
] as const;

export type BrowserAiPreset = (typeof BROWSER_AI_PRESETS)[number];

export interface PageQuote {
  readonly kind: "selection" | "page" | "x-post" | "link" | "video";
  readonly title: string;
  readonly url: string;
  readonly text: string;
  readonly sourceLabel?: string;
}

export const PAGE_QUOTE_MAX_TEXT_CHARS = 8000;

const SOURCE_LABELS: Record<PageQuote["kind"], string> = {
  selection: "网页选区",
  page: "网页正文",
  "x-post": "X",
  link: "仅网页链接（未能读取正文）",
  video: "视频当前进度",
};

const { xOrigin, statusId } = createXPostExtractor();
const CANONICAL_X_POST = /^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/(\d{1,25})$/;

/** 读取那一刻网页还停在 `url`。取引文要等网页回应，期间换了页读到的就是别页内容。 */
function readFromPage(value: Record<string, unknown>, url: string): boolean {
  try {
    return value.pageUrl === new URL(url).href;
  } catch {
    return false;
  }
}

function trustedXPostUrl(
  value: Record<string, unknown>,
  pageUrl: string,
  pageOrigin: string,
  sourceUrl: string,
): string | null {
  if (xOrigin(sourceUrl) !== pageOrigin || typeof value.postUrl !== "string") return null;
  const post = CANONICAL_X_POST.exec(value.postUrl);
  if (!post?.[1]) return null;
  const currentId = statusId(new URL(pageUrl));
  return currentId && currentId !== post[1] ? null : post[0];
}

export function parsePageQuote(
  raw: unknown,
  fallback: { url: string; title: string },
  sourceUrl = "",
): PageQuote {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const text =
    typeof value.text === "string" && readFromPage(value, fallback.url) ? value.text.trim() : "";
  const title =
    typeof value.title === "string" && value.title.trim() ? value.title.trim() : fallback.title;
  const url = fallback.url;
  if (text && value.kind === "selection") return { kind: "selection", title, url, text };
  const pageOrigin = xOrigin(url);
  if (text && value.kind === "page" && pageOrigin === null)
    return { kind: "page", title, url, text };
  if (text && (value.kind === "x-post" || value.kind === "link") && pageOrigin !== null) {
    const postUrl = trustedXPostUrl(value, url, pageOrigin, sourceUrl);
    // 主帖没取到时，提取器给的是链接加说明；说明要进草稿，否则只剩一个看不出原因的裸链接。
    if (postUrl && value.kind === "link") {
      return { kind: "link", title: fallback.title, url: postUrl, text };
    }
    if (postUrl) {
      return {
        kind: "x-post",
        title,
        url: postUrl,
        text,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- 写进模型读取的引文来源字段。
        ...(value.translated === true ? { sourceLabel: "X 页面机翻" } : {}),
      };
    }
  }
  return { kind: "link", title: fallback.title, url, text: url };
}

// 网页引文没有自己的上下文类型：借评审评论加 `quote:` 分区（与桌面同），发送时代理看到的是 web-quote。
export function buildQuoteContext(quote: PageQuote, id: string): ReviewCommentContextRecord {
  const title = (quote.title.trim() || quote.url).slice(0, COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS);
  const text =
    quote.text.length > PAGE_QUOTE_MAX_TEXT_CHARS
      ? `${quote.text.slice(0, PAGE_QUOTE_MAX_TEXT_CHARS)}\n…（正文已截断）`
      : quote.text;
  return {
    version: 1,
    kind: "review-comment",
    contextId: ComposerContextId.make(id),
    label: sanitizeComposerContextLabel(title, "review-comment").slice(
      0,
      COMPOSER_CONTEXT_LABEL_MAX_CHARS,
    ),
    sectionId: quoteSectionId(id),
    sectionTitle: title,
    filePath: (quote.url || title).slice(0, 2048),
    startIndex: 0,
    endIndex: 0,
    rangeLabel: (quote.sourceLabel?.trim() || SOURCE_LABELS[quote.kind]).slice(
      0,
      COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS,
    ),
    text: "",
    diff: text.slice(0, COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS),
    fenceLanguage: "text",
  };
}
