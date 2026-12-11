// fork：会话页头部的「语音对话」按钮，见 fork-notes/voice-assistant.md。
import { useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import { voiceConversationSupported } from "./VoiceConversationBar.cn";
import { voiceConversation, voiceConversationKey } from "./voiceConversation.cn";

/** Starts or ends the voice conversation; while a reply is read, a tap cuts it off and listens. */
export function useVoiceConversationAction(
  environmentId: string,
  threadId: string,
  draft: boolean | undefined,
): ReadonlyArray<AppBarAction> {
  const gt = useGT();
  const conversation = useSyncExternalStore(voiceConversation.subscribe, voiceConversation.get);
  const readAloud = useReadAloudSettings();
  if (!voiceConversationSupported || draft) return [];
  const key = voiceConversationKey(environmentId, threadId);
  const phase = conversation?.key === key ? conversation.phase : null;
  return [
    {
      accessibilityLabel:
        phase === null
          ? gt`Start voice conversation`
          : phase === "speaking"
            ? gt`Stop reading and listen`
            : gt`End voice conversation`,
      icon: "headphones",
      selected: phase !== null,
      separateBackground: false,
      onPress: () => {
        // Replies are read with the app's read aloud, which is off until a voice is chosen.
        if (phase === null && readAloud.provider === "off") {
          Dialog.alert(
            gt`Voice conversation`,
            gt`Replies are read with Read aloud, which is off. In Settings → Voice → Read aloud, choose a voice such as System voices, then try again.`,
          );
          return;
        }
        voiceConversation.dispatch({ type: "toggle", key });
      },
    },
  ];
}
