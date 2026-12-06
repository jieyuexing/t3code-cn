// fork：语音助手 S1「朗读回复」的会话跟读，见 fork-notes/voice-assistant.md。
// 同一时刻只有一个会话占用发声：后占用的会话让先前的停下。
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";

import {
  advanceReplyReader,
  muteReplyReader,
  NEW_REPLY_READER,
  type ThreadRow,
} from "./replySpeech.cn";
import type { Speaker } from "./speaker.cn";

/** Where the per-thread switch is kept; native SharedPreferences on Android. */
export interface ThreadSwitchStore {
  enabledThreads(): ReadonlyArray<string>;
  setThreadEnabled(key: string, enabled: boolean): void;
}

export const voiceReplyThreadKey = (environmentId: string, threadId: string) =>
  `${environmentId}:${threadId}`;

/** The thread's rows in order, with text for its own assistant replies (not those a fork inherited). */
export function threadRowsOf(
  visible: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<ThreadRow> {
  return visible.map((row) => ({
    id: row.item.id,
    reply:
      row.item.type === "assistant_message" && row.visibility === "local"
        ? { text: row.item.text, streaming: row.item.streaming }
        : null,
  }));
}

export function createVoiceReplySession(speaker: Speaker, store: ThreadSwitchStore) {
  let enabled: ReadonlySet<string> | null = null;
  const enabledListeners = new Set<() => void>();
  const claims = new Map<string, number>();
  let owner: string | null = null;
  let reader = NEW_REPLY_READER;

  const enabledThreads = () => (enabled ??= new Set(store.enabledThreads()));

  return {
    speaker,
    isEnabled: (key: string) => enabledThreads().has(key),
    setEnabled(key: string, on: boolean) {
      const next = new Set(enabledThreads());
      if (on) next.add(key);
      else next.delete(key);
      enabled = next;
      store.setThreadEnabled(key, on);
      for (const listener of enabledListeners) listener();
    },
    subscribeEnabled(listener: () => void) {
      enabledListeners.add(listener);
      return () => enabledListeners.delete(listener);
    },
    /**
     * The thread on screen with reading on takes the speaker; replies already shown stay unread.
     * Claims are counted per thread, since one thread can have more than one header mounted.
     */
    claim(key: string) {
      claims.set(key, (claims.get(key) ?? 0) + 1);
      if (owner === key) return;
      if (owner !== null) speaker.stop();
      owner = key;
      reader = NEW_REPLY_READER;
    },
    /** When the owner's last claim goes, the speaker stops and passes to another claimed thread. */
    release(key: string) {
      const count = (claims.get(key) ?? 0) - 1;
      if (count > 0) {
        claims.set(key, count);
        return;
      }
      claims.delete(key);
      if (owner !== key) return;
      speaker.stop();
      owner = claims.keys().next().value ?? null;
      reader = NEW_REPLY_READER;
    },
    update(key: string, visible: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) {
      if (owner !== key) return;
      const next = advanceReplyReader(reader, threadRowsOf(visible));
      reader = next.reader;
      for (const sentence of next.sentences) speaker.speak(sentence);
    },
    stop() {
      speaker.stop();
      reader = muteReplyReader(reader);
    },
  };
}

export type VoiceReplySession = ReturnType<typeof createVoiceReplySession>;
