import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  learningForkPreset,
  type ThreadForkMode,
} from "@t3tools/client-runtime/state/thread-workflows";
import { type EnvironmentId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  composerContextImportsAtom,
  composerDraftsLoadedAtom,
  getComposerDraftSnapshot,
  isComposerDraftEmpty,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { waitForThreadShell, watchShownPage } from "./threadForkNavigation";

function isLearningDraftEmpty(draftKey: string): boolean {
  if (!appAtomRegistry.get(composerDraftsLoadedAtom)) return false;
  if (appAtomRegistry.get(composerContextImportsAtom)[draftKey]) return false;
  const draft = getComposerDraftSnapshot(draftKey);
  return (
    isComposerDraftEmpty(draft) &&
    (draft.context?.records.length ?? 0) === 0 &&
    (draft.importedShareIds?.length ?? 0) === 0 &&
    draft.project === undefined
  );
}

export function useForkFromRun(environmentId: EnvironmentId, sourceTitle: string) {
  const gt = useGT();
  const m = useMessages();
  const forkFromRun = useAtomCommand(threadEnvironment.forkFromRun, "fork from response");
  const selectDetail = useSelectWorkspaceDetail();
  const [busyAction, setBusyAction] = useState<"fork" | "learn" | null>(null);
  const busyRef = useRef(false);
  const busy = busyAction !== null;
  const fork = ({
    sourceThreadId,
    runId,
    mode = "default",
  }: {
    sourceThreadId: ThreadId;
    runId: RunId;
    mode?: ThreadForkMode;
  }) => {
    if (busyRef.current) return;
    const isLearn = mode === "learn";
    const learningPreset = isLearn ? learningForkPreset(sourceTitle, m) : null;
    const targetThreadId = ThreadId.make(uuidv4());
    const stillOnSourcePage = watchShownPage();
    busyRef.current = true;
    setBusyAction(isLearn ? "learn" : "fork");
    void Haptics.selectionAsync();
    void forkFromRun({
      environmentId,
      input: {
        sourceThreadId,
        targetThreadId,
        runId,
        title: learningPreset ? learningPreset.title : gt`${{ title: sourceTitle }} fork`,
        creationSource: "mobile",
      },
    })
      .then(async (result) => {
        if (isAtomCommandInterrupted(result)) return;
        if (result._tag !== "Success") {
          Dialog.alert(
            gt`Could not confirm fork`,
            gt`Reconnect and check the thread list before trying again.`,
          );
          return;
        }
        const targetThreadReady = await waitForThreadShell(
          scopeThreadRef(environmentId, targetThreadId),
        );
        if (!targetThreadReady) {
          Dialog.alert(
            gt`Fork created`,
            gt`Its thread data did not reach this client. Reconnect and try opening it from the thread list.`,
          );
          return;
        }
        if (learningPreset !== null) {
          try {
            await waitForComposerDraftsLoaded();
            const draftKey = scopedThreadKey(environmentId, targetThreadId);
            if (isLearningDraftEmpty(draftKey)) {
              setComposerDraftText(draftKey, learningPreset.prompt);
            }
          } catch (cause) {
            console.warn("[fork] failed to prefill learning draft", cause);
          }
        }
        if (!stillOnSourcePage()) return;
        selectDetail({
          name: "Thread",
          params: { environmentId, threadId: targetThreadId },
        });
      })
      .finally(() => {
        busyRef.current = false;
        setBusyAction(null);
      });
  };
  return { fork, busy, busyAction };
}
