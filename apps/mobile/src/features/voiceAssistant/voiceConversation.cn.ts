// fork：语音对话的纯逻辑：说话 → 自动发出 → 等本轮完成 → 用上游朗读读出回复 → 再听，见 fork-notes/voice-assistant.md。
// 同一时刻只有一个会话在对话；状态只在内存里，App 重启后不恢复。
import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";

export type ConversationPhase = "listening" | "transcribing" | "sending" | "waiting" | "speaking";

/** The turn's final answer, read aloud as the message its own read-aloud button reads. */
export interface ConversationReply {
  readonly messageId: string;
  readonly text: string;
}

export interface Conversation {
  readonly key: string;
  readonly phase: ConversationPhase;
  /** Bumped on every phase entry, so the driver acts once per entry. */
  readonly step: number;
  /** Listens in a row that heard nothing. */
  readonly misses: number;
  /** Set only while speaking. */
  readonly reply: ConversationReply | null;
}

export type ConversationEvent =
  | { readonly type: "toggle"; readonly key: string }
  | { readonly type: "leave"; readonly key: string }
  /** The recording ended and its transcription is running. */
  | { readonly type: "finishing" }
  /** The transcript is in the draft, ready to send. */
  | { readonly type: "transcribed" }
  | { readonly type: "no-speech" }
  | { readonly type: "failed" }
  | { readonly type: "sent" }
  | { readonly type: "turn-done"; readonly reply: ConversationReply | null }
  | { readonly type: "spoken" };

export const MAX_MISSES = 2;

export const voiceConversationKey = (environmentId: string, threadId: string) =>
  `${environmentId}:${threadId}`;

/** The id upstream read-aloud gives a reply in this thread (`ThreadFeed`), so its player shows it. */
export const voiceReplyReadAloudId = (key: string, messageId: string) => `${key}:${messageId}`;

function enter(
  state: Conversation,
  phase: ConversationPhase,
  changes: Partial<Pick<Conversation, "misses" | "reply">> = {},
): Conversation {
  return { ...state, reply: null, ...changes, phase, step: state.step + 1 };
}

/** Events that do not fit the current phase are stale and change nothing. */
export function conversationStep(
  state: Conversation | null,
  event: ConversationEvent,
): Conversation | null {
  if (event.type === "toggle") {
    if (state?.key !== event.key) {
      return { key: event.key, phase: "listening", step: 0, misses: 0, reply: null };
    }
    // Tapping while a reply is read interrupts it and listens; any other tap ends the conversation.
    return state.phase === "speaking" ? enter(state, "listening") : null;
  }
  if (state === null) return null;
  if (event.type === "leave") return state.key === event.key ? null : state;
  switch (event.type) {
    case "failed":
      return null;
    case "finishing":
      return state.phase === "listening" ? enter(state, "transcribing") : state;
    case "transcribed":
      return state.phase === "listening" || state.phase === "transcribing"
        ? enter(state, "sending", { misses: 0 })
        : state;
    case "no-speech": {
      if (state.phase !== "listening" && state.phase !== "transcribing") return state;
      const misses = state.misses + 1;
      return misses >= MAX_MISSES ? null : enter(state, "listening", { misses });
    }
    case "sent":
      return state.phase === "sending" ? enter(state, "waiting") : state;
    case "turn-done":
      if (state.phase !== "waiting") return state;
      return event.reply === null
        ? enter(state, "listening")
        : enter(state, "speaking", { reply: event.reply });
    case "spoken":
      return state.phase === "speaking" ? enter(state, "listening") : state;
  }
}

export function createConversationStore() {
  let state: Conversation | null = null;
  const listeners = new Set<() => void>();
  return {
    get: (): Conversation | null => state,
    dispatch(event: ConversationEvent) {
      const next = conversationStep(state, event);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const voiceConversation = createConversationStore();

// Normalized meter level (0–1, see voiceInputMetering) that counts as speech; room noise sits below.
const SPEECH_LEVEL = 0.12;
export const QUIET_AFTER_SPEECH_MS = 2_000;
export const NO_SPEECH_MS = 8_000;

export interface SilenceWatch {
  readonly startedAt: number;
  readonly lastSpeechAt: number | null;
}

export const watchSilence = (now: number): SilenceWatch => ({ startedAt: now, lastSpeechAt: null });

/**
 * Feeds one meter level. Done once speech was heard and then the room stayed quiet, or when
 * nothing was heard for a while (`lastSpeechAt` still null: an empty listen).
 */
export function hearLevel(
  watch: SilenceWatch,
  level: number,
  now: number,
): { readonly watch: SilenceWatch; readonly done: boolean } {
  const next = level >= SPEECH_LEVEL ? { ...watch, lastSpeechAt: now } : watch;
  const done =
    next.lastSpeechAt === null
      ? now - next.startedAt >= NO_SPEECH_MS
      : now - next.lastSpeechAt >= QUIET_AFTER_SPEECH_MS;
  return { watch: next, done };
}

/** The thread's own latest answer after the latest user message; null while it still streams. */
export function finalReplyOf(
  visible: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ConversationReply | null {
  const lastUser = visible.findLastIndex((row) => row.item.type === "user_message");
  for (let index = visible.length - 1; index > lastUser; index -= 1) {
    const row = visible[index]!;
    const item = row.item;
    if (
      row.visibility === "local" &&
      item.type === "assistant_message" &&
      item.phase !== "commentary" &&
      item.text.trim() !== ""
    ) {
      return item.streaming ? null : { messageId: item.messageId, text: item.text };
    }
  }
  return null;
}

/**
 * Where reading reply `id` stands. `settled` is whether the `start()` this conversation made has
 * returned. Idle alone is not done: a start passes through idle before loading, and a jump, seek
 * or speed change starts the same reply again; a start that reads nothing (only code, read aloud
 * off) never leaves idle, so idle counts only once that start returned.
 */
export function readingOutcome(input: {
  readonly settled: boolean;
  readonly state: ReadAloudState;
  readonly id: string;
  readonly reading: boolean;
}): "reading" | "done" | "failed" {
  if (input.state.status === "error" && input.state.id === input.id) return "failed";
  if (!input.settled || input.reading) return "reading";
  return "done";
}
