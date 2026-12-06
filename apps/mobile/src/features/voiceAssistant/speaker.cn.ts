// fork：语音助手的发声接口与安卓系统 TTS 实现，见 fork-notes/voice-assistant.md。
// S2 的前台常驻服务换一个 Speaker 实现即可，会话跟读逻辑不变。
import { requireOptionalNativeModule } from "expo";

export interface Speaker {
  /** Queues one utterance after those already queued. */
  speak(text: string): void;
  /** Silences the current utterance and drops the queue at once. */
  stop(): void;
  isSpeaking(): boolean;
  subscribe(listener: () => void): () => void;
}

export type SpeakerErrorCode = "init-failed" | "no-chinese" | "speak-failed";

interface VoiceAssistantNativeModule {
  speak(text: string): void;
  stop(): void;
  enabledThreads(): ReadonlyArray<string>;
  setThreadEnabled(key: string, enabled: boolean): void;
  addListener(
    event: "onSpeakingChange",
    listener: (event: { readonly speaking: boolean }) => void,
  ): { remove(): void };
  addListener(
    event: "onSpeakerError",
    listener: (event: { readonly code: SpeakerErrorCode }) => void,
  ): { remove(): void };
}

/** Android only; null on iOS and on a dev client built before the module existed. */
export const voiceAssistantNative =
  requireOptionalNativeModule<VoiceAssistantNativeModule>("T3VoiceAssistantCn");

export function createNativeSpeaker(native: VoiceAssistantNativeModule): Speaker {
  let speaking = false;
  const listeners = new Set<() => void>();
  native.addListener("onSpeakingChange", (event) => {
    if (event.speaking === speaking) return;
    speaking = event.speaking;
    for (const listener of listeners) listener();
  });
  return {
    speak: (text) => native.speak(text),
    stop: () => native.stop(),
    isSpeaking: () => speaking,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
