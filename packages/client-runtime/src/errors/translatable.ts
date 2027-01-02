import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { isMsg, mSource, msg, type M, type Msg } from "gt-i18n";

/** What `msg()` returns: plain text, or an object that carries the text's values or context. */
export type Marked = string | Msg;
export const Marked = Schema.Union([Schema.String, Schema.declare(isMsg)]);
export const isMarked = Schema.is(Marked);

/**
 * One or more `msg()` sentences shown together, joined by a space. Errors carry it beside
 * their English `message` so logs and English comparisons keep working.
 */
export type MarkedText = ReadonlyArray<Marked>;
export const MarkedText = Schema.Array(Marked);
const isMarkedText = Schema.is(MarkedText);
const isDispatchCommandError = Schema.is(OrchestrationV2DispatchCommandError);

// 服务端通过 RPC 返回固定原文。按命令和完整原因识别，避免把其他错误误当成可翻译文案。
const mountRefusals = new Map<string, ReadonlySet<string>>([
  [
    "thread.tag.set",
    new Set([msg("Return the thread from its captain before creating a manual association.")]),
  ],
  [
    "thread.captain.assign",
    new Set([
      msg(
        "This thread is manually mounted under another thread. Remove that manual association before handing it over to a captain.",
      ),
      msg(
        "This thread has manually mounted sessions under it. Remove those manual associations before handing it over to a captain.",
      ),
      msg("Cannot hand a protected company thread over to a captain outside that scope."),
    ]),
  ],
]);

export function markedTextEnglish(text: MarkedText): string {
  return resolveMarkedText(text);
}

export function resolveMarkedText(text: MarkedText, resolve: M = mSource): string {
  return text.map((sentence) => resolve(sentence)).join(" ");
}

/** `detail` in English plus the marked text, for errors whose `message` reads `detail`. */
export function translatableDetail(...text: MarkedText): {
  readonly detail: string;
  readonly i18nMessage: MarkedText;
} {
  return { detail: markedTextEnglish(text), i18nMessage: text };
}

/** `message` in English plus the marked text. */
export function translatableMessage(...text: MarkedText): {
  readonly message: string;
  readonly i18nMessage: MarkedText;
} {
  return { message: markedTextEnglish(text), i18nMessage: text };
}

export function errorI18nMessage(error: unknown): MarkedText | undefined {
  if (typeof error !== "object" || error === null || !("i18nMessage" in error)) return undefined;
  const text = error.i18nMessage;
  return isMarkedText(text) ? text : undefined;
}

/**
 * What to show for an error: its marked text or a known dispatch refusal in the active language,
 * otherwise its non-empty `message`, otherwise null.
 */
export function errorDisplayMessage(error: unknown, resolve: M = mSource): string | null {
  const text = errorI18nMessage(error);
  if (text !== undefined) return resolveMarkedText(text, resolve);
  if (typeof error !== "object" || error === null || !("message" in error)) return null;
  if (typeof error.message !== "string" || error.message.trim().length === 0) return null;
  if (isDispatchCommandError(error) && mountRefusals.get(error.commandType)?.has(error.message)) {
    return resolve(error.message);
  }
  return error.message;
}

/**
 * A thrown `Error`'s display text, including a plain empty message, or null for other values.
 */
export function thrownErrorMessage(error: unknown, resolve: M = mSource): string | null {
  if (!(error instanceof Error)) return null;
  return errorDisplayMessage(error, resolve) ?? error.message;
}

/** Carries another error's message, and its marked text when it has one, into `detail`. */
export function detailFromError(error: { readonly message: string }): {
  readonly detail: string;
  readonly i18nMessage?: MarkedText;
} {
  const text = errorI18nMessage(error);
  return text === undefined
    ? { detail: error.message }
    : { detail: error.message, i18nMessage: text };
}

/** Carries another error's message, and its marked text when it has one, into `message`. */
export function messageFromError(error: { readonly message: string }): {
  readonly message: string;
  readonly i18nMessage?: MarkedText;
} {
  const text = errorI18nMessage(error);
  return text === undefined
    ? { message: error.message }
    : { message: error.message, i18nMessage: text };
}

/** A plain `Error` whose `message` stays English and that carries its marked text. */
export function translatableError(
  ...text: MarkedText
): Error & { readonly i18nMessage: MarkedText } {
  return Object.assign(new Error(markedTextEnglish(text)), { i18nMessage: text });
}

/**
 * Attaches marked text to an error whose class lives in `@t3tools/contracts`, so it cannot
 * declare the field. Use only when the error's `message` is exactly that text in English.
 */
export function withI18nMessage<E extends Error>(
  error: E,
  ...text: MarkedText
): E & { readonly i18nMessage: MarkedText } {
  return Object.assign(error, { i18nMessage: text });
}
