// fork：语音对话的驱动与状态条，挂在会话输入框上方，见 fork-notes/voice-assistant.md。
// 复用输入框自己的听写（波形、提前结束、转写写进草稿）与发送路径，朗读走上游 read-aloud，
// 只补「静音收尾、自动发出、读完再听」。
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useIsFocused } from "@react-navigation/native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useAppForeground } from "../../lib/appState";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails } from "../../state/threads";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { useWorkspaceTabsSelector } from "../layout/workspace/WorkspaceTabsContext";
import { readAloudController } from "../read-aloud/playback";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import type { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { voiceRouteAtom } from "../voice-input/voiceDestination";
import {
  finalReplyOf,
  hearLevel,
  readingOutcome,
  voiceConversation,
  voiceConversationKey,
  voiceReplyReadAloudId,
  watchSilence,
  type ConversationEvent,
} from "./voiceConversation.cn";

const METER_POLL_MS = 100;
// Lets the last listen release the microphone and the reply's last words die away.
const LISTEN_DELAY_MS = 600;
// A microphone that never starts (a permission prompt left open, a stuck engine) ends the conversation.
const RECORDING_START_TIMEOUT_MS = 20_000;
// A send that never starts a turn (offline, refused) ends the conversation instead of hanging.
const TURN_START_TIMEOUT_MS = 30_000;
// The run can settle a moment before its final answer stops streaming.
const FINAL_REPLY_GRACE_MS = 3_000;

/** Voice conversation runs only in the fork's own Android build; iOS uses the official app. */
export const voiceConversationSupported = Platform.OS === "android";

/** Acts only if the conversation is still at the phase entry that started the async work. */
function dispatchAt(step: number, event: ConversationEvent) {
  if (voiceConversation.get()?.step === step) voiceConversation.dispatch(event);
}

/** Stops read aloud when it reads a reply of the thread `key`. */
function stopReadingThread(key: string) {
  if (readAloudController.getSnapshot().id?.startsWith(`${key}:`)) readAloudController.stop();
}

export function VoiceConversationBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftKey: string;
  readonly hidden: boolean;
  readonly busy: boolean;
  readonly voiceInput: ReturnType<typeof useVoiceInputController>;
  readonly onSend: () => Promise<void>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const m = useEffectEvent((message: Parameters<typeof messages>[0]) => messages(message));
  const key = voiceConversationKey(props.environmentId, props.threadId);
  const conversation = useSyncExternalStore(voiceConversation.subscribe, voiceConversation.get);
  const mine = voiceConversationSupported && conversation?.key === key ? conversation : null;
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const tab = useWorkspaceTabsSelector((state) => state.selectedTab);
  const present =
    focused && foreground && !props.hidden && (tab === undefined || tab === "threads");
  const readAloudSettings = useReadAloudSettings();
  // Async steps reach the composer's current dictation and send, not those of when they began.
  const voiceInput = useEffectEvent(() => props.voiceInput);
  const currentReadAloudSettings = useEffectEvent(() => readAloudSettings);
  const sendDraft = useEffectEvent(async () => {
    await props.onSend();
    return getComposerDraftSnapshot(props.draftKey).text.trim() === "";
  });
  const on = mine !== null;
  const phase = mine?.phase ?? null;
  const step = mine?.step ?? -1;
  const voiceState = props.voiceInput.state;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the conversation ends when its chat leaves the screen, the app goes to the background or another tab is shown
  useEffect(() => {
    if (on && !present) voiceConversation.dispatch({ type: "leave", key });
  }, [on, present, key]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the screen awake while the conversation runs, and silences the reply and the microphone on the way out
  useEffect(() => {
    if (!on) return;
    const tag = `voice-conversation:${key}`;
    const awake = activateKeepAwakeAsync(tag);
    void awake.catch(() => {});
    return () => {
      void awake.then(() => deactivateKeepAwake(tag)).catch(() => {});
      // Read aloud keeps playing in the background by default; a conversation is foreground only.
      stopReadingThread(key);
      const dictation = voiceInput();
      if (voiceInputBlocksSubmission(dictation.state)) dictation.cancel();
    };
  }, [on, key]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs each phase's device work (microphone, send, read aloud) once per phase entry
  useEffect(() => {
    if (mine === null || !present) return;
    switch (mine.phase) {
      case "listening": {
        // The microphone would hear the reply: nothing reads while listening.
        if (readAloudController.getSnapshot().id !== null) readAloudController.stop();
        const begin = setTimeout(() => voiceInput().start(), LISTEN_DELAY_MS);
        const stuck = setTimeout(() => {
          if (voiceInput().state.phase !== "recording") dispatchAt(mine.step, { type: "failed" });
        }, RECORDING_START_TIMEOUT_MS);
        return () => {
          clearTimeout(begin);
          clearTimeout(stuck);
        };
      }
      case "sending":
        void sendDraft().then(
          (sent) => dispatchAt(mine.step, { type: sent ? "sent" : "failed" }),
          () => dispatchAt(mine.step, { type: "failed" }),
        );
        return;
      case "speaking": {
        if (mine.reply === null) return;
        const id = voiceReplyReadAloudId(key, mine.reply.messageId);
        let settled = false;
        let pending: ReturnType<typeof setTimeout> | null = null;
        // Judged after the change settles: a restart publishes idle and loading in one go.
        const judge = () => {
          if (pending !== null) clearTimeout(pending);
          pending = setTimeout(() => {
            pending = null;
            const state = readAloudController.getSnapshot();
            const outcome = readingOutcome({
              settled,
              state,
              id,
              reading: readAloudController.isReading(id),
            });
            if (outcome === "done") dispatchAt(mine.step, { type: "spoken" });
            else if (outcome === "failed") {
              Dialog.alert(m(msg("Voice conversation")), state.error);
              dispatchAt(mine.step, { type: "failed" });
            }
          }, 0);
        };
        const unsubscribe = readAloudController.subscribe(judge);
        void readAloudController
          .start(id, mine.reply.text, currentReadAloudSettings())
          .finally(() => {
            settled = true;
            judge();
          });
        return () => {
          unsubscribe();
          if (pending !== null) clearTimeout(pending);
        };
      }
    }
  }, [mine, present, key]);

  const previousVoiceState = useRef(voiceState);
  const discarding = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the composer's dictation: its transcript, an empty listen, or a failure moves the conversation on
  useEffect(() => {
    const previous = previousVoiceState.current.phase;
    const changed = previousVoiceState.current !== voiceState;
    previousVoiceState.current = voiceState;
    // States, not phases: a start that fails again lands on a new error state.
    if (!changed || (phase !== "listening" && phase !== "transcribing")) return;
    if (voiceState.phase === "recording") {
      discarding.current = false;
    } else if (voiceState.phase === "transcribing" || voiceState.phase === "post-processing") {
      voiceConversation.dispatch({ type: "finishing" });
    } else if (voiceState.phase === "idle") {
      const finished = previous === "transcribing" || previous === "post-processing";
      voiceConversation.dispatch({
        type: finished ? "transcribed" : discarding.current ? "no-speech" : "failed",
      });
      discarding.current = false;
    } else if (voiceState.phase === "error") {
      // Silence comes back as an empty transcript or the engine's own failure; a restart that
      // still finds the last listen holding the microphone is retried the same way.
      if (
        voiceState.errorCode === "no-speech" ||
        voiceState.errorCode === "transcription-failed" ||
        voiceState.errorCode === "already-recording" ||
        voiceState.errorCode === "still-transcribing"
      ) {
        voiceConversation.dispatch({ type: "no-speech" });
        return;
      }
      if (voiceState.errorCode === "unavailable") {
        // The route is where dictation sends audio; none means this phone transcribes itself.
        Dialog.alert(
          m(msg("Voice conversation")),
          appAtomRegistry.get(voiceRouteAtom) === null
            ? m(
                msg(
                  "This phone cannot transcribe speech itself. In Settings → Voice, choose a computer or a cloud service to transcribe on, then try again.",
                ),
              )
            : m(
                msg(
                  "The transcription you chose in Settings → Voice is not ready. Check it there, then try again.",
                ),
              ),
        );
      }
      voiceConversation.dispatch({ type: "failed" });
    }
  }, [voiceState, phase]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the recording's meter to end the listen after a pause
  useEffect(() => {
    if (phase !== "listening" || voiceState.phase !== "recording") return;
    let watch = watchSilence(Date.now());
    const timer = setInterval(() => {
      const levels = voiceInput().audioLevels.value;
      const heard = hearLevel(watch, levels.at(-1) ?? 0, Date.now());
      watch = heard.watch;
      if (!heard.done) return;
      clearInterval(timer);
      // Nothing heard is dropped untranscribed: some models turn silence into words.
      if (heard.watch.lastSpeechAt === null) {
        discarding.current = true;
        voiceInput().cancel();
      } else {
        void voiceInput().stop();
      }
    }, METER_POLL_MS);
    return () => clearInterval(timer);
  }, [phase, voiceState.phase]);

  const sawBusy = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a send that never starts a turn ends the conversation
  useEffect(() => {
    if (phase !== "waiting") return;
    sawBusy.current = false;
    const timeout = setTimeout(() => {
      if (!sawBusy.current) dispatchAt(step, { type: "failed" });
    }, TURN_START_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [phase, step]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the turn is done once the thread went busy and settled again; its final answer is then read
  useEffect(() => {
    if (phase !== "waiting") return;
    if (props.busy) {
      sawBusy.current = true;
      return;
    }
    if (!sawBusy.current) return;
    const atom = environmentThreadDetails.visibleTurnItemsAtom(
      scopeThreadRef(props.environmentId, props.threadId),
    );
    let stopWatching = () => {};
    const grace = setTimeout(() => {
      stopWatching();
      dispatchAt(step, { type: "turn-done", reply: null });
    }, FINAL_REPLY_GRACE_MS);
    stopWatching = appAtomRegistry.subscribe(
      atom,
      (items) => {
        const reply = finalReplyOf(items);
        if (reply === null) return;
        clearTimeout(grace);
        dispatchAt(step, { type: "turn-done", reply });
      },
      { immediate: true },
    );
    return () => {
      clearTimeout(grace);
      stopWatching();
    };
  }, [phase, step, props.busy, props.environmentId, props.threadId]);

  if (mine === null || !present) return null;
  const status =
    mine.phase === "listening"
      ? gt`Listening… pause when you are done`
      : mine.phase === "waiting"
        ? gt`Waiting for the reply…`
        : mine.phase === "speaking"
          ? gt`Reading the reply aloud…`
          : gt`Sending what you said…`;
  return (
    <View className="flex-row items-center gap-2 pb-2">
      <SymbolView name="headphones" size={14} tintColorClassName="accent-icon" type="monochrome" />
      <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
        {status}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`End voice conversation`}
        hitSlop={8}
        onPress={() => voiceConversation.dispatch({ type: "leave", key })}
        className="size-8 items-center justify-center active:opacity-70"
      >
        <SymbolView name="xmark" size={12} tintColorClassName="accent-icon" type="monochrome" />
      </Pressable>
    </View>
  );
}
