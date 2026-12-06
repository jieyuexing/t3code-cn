// fork：会话页头部的「朗读回复」开关与「停止朗读」按钮，见 fork-notes/voice-assistant.md。
import { useAtomSubscribe } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ThreadId,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { useIsFocused } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import { msg, useGT } from "gt-react-native";
import { useEffect, useSyncExternalStore } from "react";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { useAppForeground } from "../../lib/appState";
import { environmentThreadDetails } from "../../state/threads";
import { createNativeSpeaker, voiceAssistantNative, type SpeakerErrorCode } from "./speaker.cn";
import {
  createVoiceReplySession,
  voiceReplyThreadKey,
  type VoiceReplySession,
} from "./voiceReplySession.cn";

const SPEAKER_ERRORS: Readonly<Record<SpeakerErrorCode, string>> = {
  "init-failed": msg(
    "The system text-to-speech engine did not start. Check the default engine in Android settings.",
  ),
  "no-chinese": msg(
    "The system text-to-speech engine has no Chinese voice. Install Chinese voice data for it in Android settings.",
  ),
  "speak-failed": msg("The system text-to-speech engine could not read this reply."),
};

function createSession(): VoiceReplySession | null {
  const native = voiceAssistantNative;
  if (native === null) return null;
  native.addListener("onSpeakerError", (event) => {
    Dialog.alert(m(msg("Read replies aloud")), m(SPEAKER_ERRORS[event.code]));
  });
  return createVoiceReplySession(createNativeSpeaker(native), native);
}

const session = createSession();

const NO_ITEMS = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>([]).pipe(
  Atom.withLabel("mobile-voice-reply:no-items"),
);
const noSubscription = () => () => {};
const notSpeaking = () => false;
const notEnabled = () => false;

/**
 * Header actions for reading new replies of this thread aloud: an overflow switch kept per
 * thread, and a toolbar stop button while something is being read. Empty where the device has
 * no speaker module (iOS).
 */
export function useVoiceReplyActions(
  environmentId: EnvironmentId,
  threadId: string,
  draft: boolean | undefined,
): ReadonlyArray<AppBarAction> {
  const gt = useGT();
  const key = voiceReplyThreadKey(environmentId, threadId);
  const enabled = useSyncExternalStore(
    session?.subscribeEnabled ?? noSubscription,
    session === null ? notEnabled : () => session.isEnabled(key),
  );
  const speaking = useSyncExternalStore(
    session?.speaker.subscribe ?? noSubscription,
    session?.speaker.isSpeaking ?? notSpeaking,
  );
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const active = session !== null && !draft && enabled && focused && foreground;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the device speaker while this thread is on screen with reading on
  useEffect(() => {
    if (!active) return;
    session.claim(key);
    return () => session.release(key);
  }, [active, key]);
  useAtomSubscribe(
    active
      ? environmentThreadDetails.visibleTurnItemsAtom(
          scopeThreadRef(environmentId, ThreadId.make(threadId)),
        )
      : NO_ITEMS,
    (items) => session?.update(key, items),
    { immediate: true },
  );

  if (session === null || draft) return [];
  const actions: AppBarAction[] = [];
  if (active && speaking) {
    actions.push({
      accessibilityLabel: gt`Stop reading`,
      icon: "stop.fill",
      separateBackground: false,
      onPress: () => session.stop(),
    });
  }
  actions.push({
    accessibilityLabel: enabled ? gt`Stop reading replies aloud` : gt`Read replies aloud`,
    ...(enabled ? {} : { subtitle: gt`New replies in this chat are read as they arrive` }),
    icon: "text.bubble",
    selected: enabled,
    overflowOnly: true,
    onPress: () => session.setEnabled(key, !enabled),
  });
  return actions;
}
