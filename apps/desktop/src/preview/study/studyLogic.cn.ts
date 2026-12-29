import type { StudyMessages } from "../../i18n/previewMessages.cn.ts";

import type { StudyOutcome } from "./StudyProtocol.cn.ts";

const MAX_AUTO_POP_CHARS = 1000;
const MAX_CONTEXT_CHARS = 500;
const LATIN_LETTER = /[A-Za-zÀ-ɏ]/gu;
const ANY_LETTER = /\p{L}/gu;

/** Only selections that are mostly Latin letters pop the card; Chinese pages stay quiet. */
export function isMainlyEnglish(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_AUTO_POP_CHARS) return false;
  const latin = trimmed.match(LATIN_LETTER)?.length ?? 0;
  const letters = trimmed.match(ANY_LETTER)?.length ?? 0;
  return latin > 0 && latin / letters >= 0.8;
}

/** The sentence of `block` that holds `selected`, for the dictionary's context field. */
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

export interface SentencePiece {
  readonly text: string;
  readonly word: boolean;
}

export function splitSentence(sentence: string): ReadonlyArray<SentencePiece> {
  const pieces: Array<SentencePiece> = [];
  let last = 0;
  for (const match of sentence.matchAll(/[A-Za-z]+(?:['’-][A-Za-z]+)*/gu)) {
    if (match.index > last) pieces.push({ text: sentence.slice(last, match.index), word: false });
    pieces.push({ text: match[0], word: true });
    last = match.index + match[0].length;
  }
  if (last < sentence.length) pieces.push({ text: sentence.slice(last), word: false });
  return pieces;
}

export interface StudyNotice {
  readonly text: string;
  readonly retry: boolean;
}

export interface StudyCard {
  readonly kind: "word" | "phrase" | "sentence";
  readonly text: string;
  /** `null` hides the row (sentences); an empty list shows「暂无音标」. */
  readonly phonetics: ReadonlyArray<{ readonly accent: string; readonly ipa: string }> | null;
  readonly senses: ReadonlyArray<{
    readonly pos: string;
    readonly zh: string;
    readonly en: string;
  }>;
  readonly excerpt: string | null;
  readonly translation: string | StudyNotice;
  readonly vocabHint: string | null;
}

export type StudyView =
  | { readonly type: "hidden" }
  | { readonly type: "card"; readonly card: StudyCard }
  | { readonly type: "notice"; readonly notice: StudyNotice };

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value : null;
const list = (value: unknown): ReadonlyArray<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
      )
    : [];

function translationNotice(
  unavailable: ReadonlyArray<Record<string, unknown>>,
  copy: StudyMessages,
): StudyNotice {
  const code = unavailable.find((item) => item.part === "translation")?.code;
  if (code === "translation_timeout") return { text: copy.translationTimeout, retry: true };
  if (code === "lookup_denied" || code === "translation_off") {
    return { text: copy.translationDisabled, retry: false };
  }
  return { text: copy.translationUnavailable, retry: false };
}

export function lookupView(outcome: StudyOutcome, copy: StudyMessages): StudyView {
  if (outcome.status === "skipped") return { type: "hidden" };
  if (outcome.status === "error") {
    switch (outcome.code) {
      case "haken_missing":
      case "haken_outdated":
        return { type: "hidden" };
      case "study_no_result":
        return { type: "notice", notice: { text: copy.wordNotFound, retry: false } };
      case "lookup_denied":
        return {
          type: "notice",
          notice: { text: copy.lookupDenied, retry: false },
        };
      case "study_unavailable":
        return {
          type: "notice",
          notice: { text: copy.lookupUnavailable, retry: false },
        };
      case "study_invalid_input":
        return {
          type: "notice",
          notice: { text: copy.invalidSelection, retry: false },
        };
      default:
        return { type: "notice", notice: { text: copy.lookupRetry, retry: true } };
    }
  }
  const data = outcome.data;
  const kind = data.kind === "phrase" || data.kind === "sentence" ? data.kind : "word";
  const unavailable = list(data.unavailable);
  const sentence = kind === "sentence";
  return {
    type: "card",
    card: {
      kind,
      text: str(data.text) ?? "",
      phonetics: sentence
        ? null
        : list(data.phonetics).flatMap((item) => {
            const ipa = str(item.ipa);
            return ipa === null ? [] : [{ accent: str(item.accent) ?? "unknown", ipa }];
          }),
      senses: sentence
        ? []
        : list(data.senses).flatMap((item) => {
            const zh = str(item.gloss_zh) ?? "";
            const en = str(item.gloss_en) ?? "";
            return zh || en ? [{ pos: str(item.pos) ?? "", zh, en }] : [];
          }),
      excerpt: sentence ? null : str(data.dictionary_excerpt),
      translation: str(data.translation) ?? translationNotice(unavailable, copy),
      vocabHint: unavailable.some((item) => item.code === "history_write_failed")
        ? copy.historyFailed
        : null,
    },
  };
}

export type ExplainView =
  | { readonly type: "markdown"; readonly markdown: string; readonly provider: string | null }
  | { readonly type: "notice"; readonly notice: StudyNotice };

const explainNotices = (copy: StudyMessages): Readonly<Record<string, StudyNotice>> => ({
  explain_quota: { text: copy.explainQuota, retry: false },
  explain_task_off: { text: copy.explainTaskOff, retry: false },
  explain_denied: { text: copy.explainDenied, retry: false },
  explain_timeout: { text: copy.explainTimeout, retry: true },
  explain_failed: { text: copy.explainFailed, retry: true },
  haken_missing: { text: copy.explainHakenMissing, retry: false },
  haken_outdated: { text: copy.explainOutdated, retry: false },
  haken_timeout: { text: copy.explainTimeoutRetry, retry: true },
});

export function explainView(outcome: StudyOutcome, copy: StudyMessages): ExplainView {
  if (outcome.status === "ok") {
    const markdown = str(outcome.data.explanation_md);
    if (markdown !== null) {
      return { type: "markdown", markdown, provider: str(outcome.data.provider) };
    }
  }
  const code = outcome.status === "error" ? outcome.code : "";
  return {
    type: "notice",
    notice: explainNotices(copy)[code] ?? { text: copy.explainRetry, retry: true },
  };
}

export interface MarkdownBlock {
  readonly type: "heading" | "item" | "paragraph";
  readonly runs: ReadonlyArray<{ readonly text: string; readonly bold: boolean }>;
}

/** Just enough markdown for explanations; the card builds nodes from these with textContent only. */
export function markdownBlocks(markdown: string): ReadonlyArray<MarkdownBlock> {
  const blocks: Array<MarkdownBlock> = [];
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const heading = /^#{1,6}\s+(.*)$/u.exec(line);
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/u.exec(line);
    const type = heading ? "heading" : item ? "item" : "paragraph";
    const body = heading?.[1] ?? item?.[1] ?? line;
    const runs = body
      .split(/(\*\*[^*]+\*\*)/u)
      .filter((part) => part.length > 0)
      .map((part) =>
        part.startsWith("**") && part.endsWith("**") && part.length > 4
          ? { text: part.slice(2, -2), bold: true }
          : { text: part.replace(/`/gu, ""), bold: false },
      );
    blocks.push({ type, runs });
  }
  return blocks;
}

/** haken's `compose` input limit; longer text gets a notice instead of a request. */
export const MAX_COMPOSE_CHARS = 2000;

export interface ComposeResult {
  readonly mode: "to_en" | "polish";
  /** `tone` is haken's value (kept in vocabulary notes); `toneLabel` is what the card shows. */
  readonly options: ReadonlyArray<{
    readonly text: string;
    readonly tone: string;
    readonly toneLabel: string;
    readonly note: string | null;
  }>;
  readonly changes: ReadonlyArray<{
    readonly from: string;
    readonly to: string;
    readonly why: string | null;
  }>;
  /** `note` is what 存表达 keeps: `[expr]` and the change, tone or mode the expression came from. */
  readonly expressions: ReadonlyArray<{
    readonly en: string;
    readonly zh: string | null;
    readonly note: string;
  }>;
  readonly provider: string | null;
}

export type ComposeView =
  | { readonly type: "result"; readonly result: ComposeResult }
  | { readonly type: "notice"; readonly notice: StudyNotice };

const composeFailed = (copy: StudyMessages): StudyNotice => ({
  text: copy.composeRetry,
  retry: true,
});
const composeNotices = (copy: StudyMessages): Readonly<Record<string, StudyNotice>> => ({
  compose_quota: { text: copy.composeQuota, retry: false },
  compose_task_off: { text: copy.composeTaskOff, retry: false },
  compose_denied: { text: copy.composeDenied, retry: false },
  compose_timeout: { text: copy.composeTimeout, retry: true },
  compose_failed: composeFailed(copy),
  study_invalid_input: { text: copy.invalidCompose, retry: false },
  haken_missing: { text: copy.composeHakenMissing, retry: false },
  haken_outdated: { text: copy.composeOutdated, retry: false },
  haken_timeout: { text: copy.composeTimeout, retry: true },
});

const contains = (haystack: string, needle: string) =>
  haystack.toLowerCase().includes(needle.toLowerCase());

export function composeView(outcome: StudyOutcome, copy: StudyMessages): ComposeView {
  if (outcome.status === "skipped")
    return { type: "notice", notice: { text: copy.restrictedPage, retry: false } };
  if (outcome.status === "ok") {
    const mode = outcome.data.mode === "polish" ? "polish" : "to_en";
    const toneLabels: Readonly<Record<string, string>> = {
      casual: copy.casual,
      neutral: copy.neutral,
      formal: copy.formal,
      concise: copy.concise,
    };
    const options = list(outcome.data.options).flatMap((option) => {
      const text = str(option.text);
      const tone = str(option.tone) ?? "";
      return text === null
        ? []
        : [{ text, tone, toneLabel: toneLabels[tone] ?? tone, note: str(option.note_zh) }];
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
      const origin = change?.why ?? (option?.tone || mode);
      return [{ en, zh: str(expression.zh), note: `[expr] ${origin}` }];
    });
    if (options.length > 0) {
      return {
        type: "result",
        result: { mode, options, changes, expressions, provider: str(outcome.data.provider) },
      };
    }
  }
  const code = outcome.status === "error" ? outcome.code : "";
  return { type: "notice", notice: composeNotices(copy)[code] ?? composeFailed(copy) };
}
