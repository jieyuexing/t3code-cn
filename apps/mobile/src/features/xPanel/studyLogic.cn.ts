// 移植自桌面 apps/desktop/src/preview/study/studyLogic.cn.ts（跨 app 不能互相 import）。
// 与桌面的差别：手机上划词是用户主动点的，haken 不可用、连不上电脑、站点跳过都要说清楚，不静默隐藏。

import { msg, type Msg } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";
import { ownerPresets } from "../../lib/ownerPresets.cn";

export type StudyOutcome =
  | { readonly status: "ok"; readonly data: Record<string, unknown> }
  | { readonly status: "error"; readonly code: string; readonly message: string }
  | { readonly status: "skipped"; readonly reason: string };

/** 连不上电脑或响应不合约时为 null。 */
export function parseStudyOutcome(raw: unknown): StudyOutcome | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.status === "ok" && typeof value.data === "object" && value.data !== null) {
    return { status: "ok", data: value.data as Record<string, unknown> };
  }
  if (value.status === "error" && typeof value.code === "string") {
    return {
      status: "error",
      code: value.code,
      message: typeof value.message === "string" ? value.message : "",
    };
  }
  if (value.status === "skipped") {
    return { status: "skipped", reason: typeof value.reason === "string" ? value.reason : "" };
  }
  return null;
}

const MAX_SELECTION_CHARS = 1000;
const MAX_CONTEXT_CHARS = 500;
const LATIN_LETTER = /[A-Za-zÀ-ɏ]/gu;
const ANY_LETTER = /\p{L}/gu;

export function isMainlyEnglish(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SELECTION_CHARS) return false;
  const latin = trimmed.match(LATIN_LETTER)?.length ?? 0;
  const letters = trimmed.match(ANY_LETTER)?.length ?? 0;
  return latin > 0 && latin / letters >= 0.8;
}

/** 选区所在的那一句，作查词的语境；选区本身就是整句时不带。 */
export function sentenceAround(block: string, selected: string): string | undefined {
  const text = block.replace(/\s+/gu, " ");
  const needle = selected.replace(/\s+/gu, " ").trim();
  const at = text.indexOf(needle);
  if (needle.length === 0 || at < 0) return undefined;
  const before = text.slice(0, at);
  const start =
    Math.max(...[".", "!", "?", "。", "！", "？"].map((mark) => before.lastIndexOf(mark))) + 1;
  const after = text.slice(at + needle.length);
  const endMatch = after.search(/[.!?。！？]/u);
  const end = at + needle.length + (endMatch < 0 ? after.length : endMatch + 1);
  const sentence = text.slice(start, end).trim();
  return sentence === needle ? undefined : sentence.slice(0, MAX_CONTEXT_CHARS);
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value : null;
const list = (value: unknown): ReadonlyArray<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
      )
    : [];

const OFFLINE = msg(
  "Can’t reach the computer. You can still browse, but language tools are unavailable.",
);
const TOOL_FAULT_NOTICES: Readonly<Record<string, string | Msg>> = {
  missing: msg`Language tools are unavailable because ${{ tool: "{tool}" }} isn’t installed on the computer`,
  outdated: msg`Update ${{ tool: "{tool}" }} on the computer`,
  timeout: msg`${{ tool: "{tool}" }} timed out. Try again later.`,
};
const SKIPPED: Readonly<Record<string, string>> = {
  intranet: msg("Lookups are unavailable on intranet pages"),
  company: msg("Lookups are unavailable on company pages"),
  unsupported: msg("Lookups are unavailable on this page"),
};

export function studyNotice(outcome: StudyOutcome | null): string | Msg | null {
  if (outcome === null) return OFFLINE;
  if (outcome.status === "skipped")
    return SKIPPED[outcome.reason] ?? msg("Lookups are unavailable on this page");
  if (outcome.status === "error") {
    const fault = ownerPresets.studyFaultPattern.exec(outcome.code)?.[1];
    const notice = fault === undefined ? undefined : TOOL_FAULT_NOTICES[fault];
    return notice ?? null;
  }
  return null;
}

export function resolveStudyNotice(notice: string | Msg, resolve: MessageResolver): string {
  return ownerPresets.studyText(resolve(notice), resolve);
}

export interface StudyCard {
  readonly kind: "word" | "phrase" | "sentence";
  readonly text: string;
  readonly phonetics: string;
  readonly senses: ReadonlyArray<{
    readonly pos: string;
    readonly zh: string;
    readonly en: string;
  }>;
  readonly translation: string | null;
  readonly translationNotice: string | Msg | null;
}

const ACCENTS: Readonly<Record<string, string>> = { uk: msg("UK"), us: msg("US") };

export function lookupView(
  outcome: StudyOutcome | null,
  resolve: MessageResolver,
): { readonly card: StudyCard } | { readonly notice: string | Msg } {
  const shared = studyNotice(outcome);
  if (shared !== null || outcome === null || outcome.status === "skipped") {
    return { notice: shared ?? OFFLINE };
  }
  if (outcome.status === "error") {
    const notices: Readonly<Record<string, string | Msg>> = {
      study_no_result: msg("No results for this word"),
      lookup_denied: msg`Lookup is unavailable because outbound translation is disabled in ${{ tool: "{tool}" }}`,
      study_unavailable: msg("The dictionary returned no results and translation is unavailable"),
      study_invalid_input: msg("The selected text can’t be looked up"),
    };
    return { notice: notices[outcome.code] ?? msg("Lookup failed. Try again later.") };
  }
  const data = outcome.data;
  const kind = data.kind === "phrase" || data.kind === "sentence" ? data.kind : "word";
  const unavailable = list(data.unavailable);
  const translationCode = unavailable.find((item) => item.part === "translation")?.code;
  return {
    card: {
      kind,
      text: str(data.text) ?? "",
      phonetics:
        kind === "sentence"
          ? ""
          : list(data.phonetics)
              .flatMap((item) => {
                const ipa = str(item.ipa);
                const accent = ACCENTS[str(item.accent) ?? ""] ?? "";
                return ipa === null ? [] : [`${accent ? resolve(accent) : ""} /${ipa}/`.trim()];
              })
              .join("  "),
      senses:
        kind === "sentence"
          ? []
          : list(data.senses).flatMap((item) => {
              const zh = str(item.gloss_zh) ?? "";
              const en = str(item.gloss_en) ?? "";
              return zh || en ? [{ pos: str(item.pos) ?? "", zh, en }] : [];
            }),
      translation: str(data.translation),
      translationNotice:
        str(data.translation) !== null
          ? null
          : translationCode === "translation_timeout"
            ? msg("Translation timed out")
            : translationCode === "lookup_denied" || translationCode === "translation_off"
              ? msg`Outbound translation is disabled in ${{ tool: "{tool}" }}`
              : msg("Translation is temporarily unavailable"),
    },
  };
}

const EXPLAIN_NOTICES: Readonly<Record<string, string | Msg>> = {
  explain_quota: msg("Explanation quota reached. Try again later."),
  explain_task_off: msg`No explanation model is configured in ${{ tool: "{tool}" }}`,
  explain_denied: msg`Outbound explanations are disabled in ${{ tool: "{tool}" }}`,
  explain_timeout: msg("Explanation timed out"),
};

export function explainView(
  outcome: StudyOutcome | null,
): { readonly markdown: string } | { readonly notice: string | Msg } {
  if (outcome?.status === "ok") {
    const markdown = str(outcome.data.explanation_md);
    if (markdown !== null) return { markdown };
  }
  const code = outcome?.status === "error" ? outcome.code : "";
  return {
    notice:
      studyNotice(outcome) ??
      EXPLAIN_NOTICES[code] ??
      msg("Couldn’t generate an explanation. Try again later."),
  };
}

export interface MarkdownBlock {
  readonly type: "heading" | "item" | "paragraph";
  readonly text: string;
}

/** 讲解只用到标题、列表与段落；加粗与行内代码记号去掉后当纯文字显示。 */
export function markdownBlocks(markdown: string): ReadonlyArray<MarkdownBlock> {
  return markdown.split("\n").flatMap((raw) => {
    const line = raw.trim();
    if (line.length === 0) return [];
    const heading = /^#{1,6}\s+(.*)$/u.exec(line);
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/u.exec(line);
    const body = (heading?.[1] ?? item?.[1] ?? line).replace(/\*\*|`/gu, "");
    return [{ type: heading ? "heading" : item ? "item" : "paragraph", text: body }];
  });
}

export const MAX_COMPOSE_CHARS = 2000;

const TONE_LABELS: Readonly<Record<string, string>> = {
  casual: msg("Casual"),
  neutral: msg("Neutral"),
  formal: msg("Formal"),
  concise: msg("Concise"),
};

export interface ComposeResult {
  readonly mode: "to_en" | "polish";
  readonly options: ReadonlyArray<{
    readonly text: string;
    readonly toneLabel: string;
    readonly note: string | null;
  }>;
  readonly changes: ReadonlyArray<{
    readonly from: string;
    readonly to: string;
    readonly why: string | null;
  }>;
  /** `note` 是「存表达」写进生词本的备注：`[expr]` 加来源的改动、语气或模式。 */
  readonly expressions: ReadonlyArray<{
    readonly en: string;
    readonly zh: string | null;
    readonly note: string;
  }>;
}

const COMPOSE_NOTICES: Readonly<Record<string, string | Msg>> = {
  compose_quota: msg("Model quota reached. Try again later."),
  compose_task_off: msg`No explanation model is configured in ${{ tool: "{tool}" }}`,
  compose_denied: msg`Outbound explanations are disabled in ${{ tool: "{tool}" }}`,
  compose_timeout: msg("Generation timed out. Try again later."),
  study_invalid_input: msg`The text is empty or exceeds ${{ max: MAX_COMPOSE_CHARS }} characters`,
};

const contains = (haystack: string, needle: string) =>
  haystack.toLowerCase().includes(needle.toLowerCase());

export function composeView(
  outcome: StudyOutcome | null,
): { readonly result: ComposeResult } | { readonly notice: string | Msg } {
  if (outcome?.status === "ok") {
    const mode = outcome.data.mode === "polish" ? "polish" : "to_en";
    const options = list(outcome.data.options).flatMap((option) => {
      const text = str(option.text);
      const tone = str(option.tone) ?? "";
      return text === null
        ? []
        : [{ text, tone, toneLabel: TONE_LABELS[tone] ?? tone, note: str(option.note_zh) }];
    });
    const changes = list(outcome.data.changes).flatMap((change) => {
      const from = str(change.from);
      const to = str(change.to);
      return from === null || to === null ? [] : [{ from, to, why: str(change.why_zh) }];
    });
    const expressions = list(outcome.data.expressions).flatMap((expression) => {
      const en = str(expression.en);
      if (en === null) return [];
      const change = changes.find((candidate) => contains(candidate.to, en));
      const option = options.find((candidate) => contains(candidate.text, en));
      return [
        { en, zh: str(expression.zh), note: `[expr] ${change?.why ?? (option?.tone || mode)}` },
      ];
    });
    if (options.length > 0) {
      return {
        result: {
          mode,
          options: options.map(({ text, toneLabel, note }) => ({ text, toneLabel, note })),
          changes,
          expressions,
        },
      };
    }
  }
  const code = outcome?.status === "error" ? outcome.code : "";
  return {
    notice:
      studyNotice(outcome) ?? COMPOSE_NOTICES[code] ?? msg("Generation failed. Try again later."),
  };
}

const HAN_LETTER = /\p{Script=Han}/gu;

/** 中转英才有本机直译；英文改写与查词不走。 */
export function isMainlyChinese(text: string): boolean {
  // 与 haken auto 一样按英文单词计数，避免「用 Rust 写的」被当成英文改写。
  return (text.match(HAN_LETTER)?.length ?? 0) > (text.match(/[a-z]+/giu)?.length ?? 0);
}

/** 直译只认成功的中转英结果，其余（失败、旧版没有接口）都当没有。 */
export function quickCompose(outcome: StudyOutcome | null): ComposeResult | null {
  if (
    outcome?.status !== "ok" ||
    outcome.data.mode !== "to_en" ||
    outcome.data.provider !== "apple"
  )
    return null;
  const view = composeView(outcome);
  return "result" in view ? view.result : null;
}

const optionKey = (text: string) =>
  text.trim().toLowerCase().replace(/\s+/gu, " ").replace(/\.$/u, "");

export interface ComposeScreen {
  readonly result: ComposeResult | null;
  /** 完整版还没回来。 */
  readonly loading: boolean;
  /** 完整版失败的说明；直译在时与直译并列。 */
  readonly notice: string | Msg | null;
}

/** `full` 为 undefined 表示完整版还在生成。直译永远排第一并留在原位，完整版成功时补在后面去重，失败时保留直译。 */
export function composeScreen(
  full: StudyOutcome | null | undefined,
  quick: ComposeResult | null,
): ComposeScreen {
  if (full === undefined) return { result: quick, loading: true, notice: null };
  const view = composeView(full);
  if ("notice" in view) return { result: quick, loading: false, notice: view.notice };
  if (quick === null) return { result: view.result, loading: false, notice: null };
  const options = [...quick.options];
  for (const option of view.result.options) {
    const key = optionKey(option.text);
    const index = options.findIndex((item) => optionKey(item.text) === key);
    const match = options[index];
    if (!match) {
      options.push(option);
    } else if (index < quick.options.length) {
      // 已显示的文字留在原位，补上模型对同一句话的语气说明。
      options[index] = {
        ...match,
        toneLabel: option.toneLabel,
        note: [match.note, option.note].filter(Boolean).join(" · "),
      };
    }
  }
  return { result: { ...view.result, options }, loading: false, notice: null };
}
