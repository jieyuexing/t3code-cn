import { useAtomValue } from "@effect/atom-react";
import { resolveV2ItemSupport } from "@t3tools/client-runtime/state/item-support";
import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  canForkProjectedAssistantItem,
  learningForkPreset,
  type ThreadForkMode,
} from "@t3tools/client-runtime/state/thread-workflows";
import { type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-i18n";
import { memo, useMemo, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { draftImportsPending, readDraftAttachments } from "../../state/composerAttachments.ts";
import {
  composerDraftsReadyAtom,
  freshSessionAtom,
  readComposerDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  pendingReviewCommentsAtom,
  reviewCommentsReadyAtom,
  waitForReviewCommentsLoaded,
} from "../../state/reviewComments.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic, showAlert } from "../../ui/uikit.ts";

const SHELL_WAIT_MS = 2_000;

/** Resolves true once a thread this client just created, such as a fork, reaches its state. */
function waitForThreadShell(ref: ScopedThreadRef): Promise<boolean> {
  const atom = environmentThreadShells.threadShellAtom(ref);
  if (appAtomRegistry.get(atom) !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(ready);
    };
    const timer = setTimeout(() => finish(false), SHELL_WAIT_MS);
    const unsubscribe = appAtomRegistry.subscribe(atom, (shell) => {
      if (shell !== null) finish(true);
    });
  });
}

const FORK_ACTIONS_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 4,
} as const;
const FORK_BUTTON_LAYOUT = {
  width: 30,
  height: 30,
  alignItems: "center",
  justifyContent: "center",
} as const;
const SPINNER_LAYOUT = { width: 16, height: 16 } as const;

function isLearningDraftEmpty(draftKey: string, ref: ScopedThreadRef): boolean {
  if (
    !appAtomRegistry.get(composerDraftsReadyAtom) ||
    !appAtomRegistry.get(reviewCommentsReadyAtom)
  ) {
    return false;
  }
  const draft = readComposerDraft(draftKey);
  return (
    draft.text.length === 0 &&
    draft.records.length === 0 &&
    draft.newChat === undefined &&
    draft.newChatPicks === undefined &&
    readDraftAttachments(draftKey).length === 0 &&
    !draftImportsPending(draftKey) &&
    !appAtomRegistry.get(freshSessionAtom(draftKey)) &&
    appAtomRegistry.get(pendingReviewCommentsAtom(ref)).length === 0
  );
}

/** apps/mobile's AssistantForkButton: a new thread that starts from this response. */
export const ForkButton = memo(function ForkButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  /** Precomputed from the current thread's projection to avoid per-row threadAtom subscriptions. */
  readonly canFork?: boolean | undefined;
}) {
  if (props.canFork !== undefined) {
    if (!props.canFork || props.projectedItem.item.runId === null) return null;
    return <ForkButtonAction threadRef={props.threadRef} projectedItem={props.projectedItem} />;
  }
  return <SubscribedForkButton threadRef={props.threadRef} projectedItem={props.projectedItem} />;
});

function SubscribedForkButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
  const { projectedItem, threadRef } = props;
  const sourceRef = useMemo(
    () =>
      projectedItem.sourceThreadId === threadRef.threadId
        ? threadRef
        : { environmentId: threadRef.environmentId, threadId: projectedItem.sourceThreadId },
    [threadRef, projectedItem.sourceThreadId],
  );
  const canFork = useAtomValue(environmentThreadDetails.quietThreadAtom(sourceRef), (scoped) =>
    canForkProjectedAssistantItem({
      projectedItem,
      capabilities:
        scoped === null
          ? undefined
          : resolveV2ItemSupport(scoped.projection, projectedItem.sourceItemId).providerSession
              ?.capabilities,
    }),
  );
  if (!canFork || projectedItem.item.runId === null) return null;
  return <ForkButtonAction threadRef={threadRef} projectedItem={projectedItem} />;
}

function ForkButtonAction(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { projectedItem } = props;
  const { fork, busy, busyAction } = useForkFromRun(props.threadRef);
  const runId = projectedItem.item.runId;
  if (runId === null) return null;

  return (
    <View layout={FORK_ACTIONS_LAYOUT}>
      <Pressable
        onPress={() => {
          void fork({ sourceThreadId: projectedItem.sourceThreadId, runId });
        }}
        disabled={busy}
        accessibilityTitle={m(msg("Fork from this response"))}
        layout={FORK_BUTTON_LAYOUT}
      >
        {busyAction === "fork" ? (
          <ActivityIndicator layout={SPINNER_LAYOUT} />
        ) : (
          <Icon name="arrow.triangle.branch" size={13} color={theme.iconSubtle} />
        )}
      </Pressable>
      <Pressable
        onPress={() => {
          void fork({ sourceThreadId: projectedItem.sourceThreadId, runId, mode: "learn" });
        }}
        disabled={busy}
        accessibilityTitle={m(msg("Learn from here"))}
        layout={FORK_BUTTON_LAYOUT}
      >
        {busyAction === "learn" ? (
          <ActivityIndicator layout={SPINNER_LAYOUT} />
        ) : (
          <Icon name="questionmark.bubble" size={13} color={theme.iconSubtle} />
        )}
      </Pressable>
    </View>
  );
}

export function useForkFromRun(threadRef: ScopedThreadRef) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const [busyAction, setBusyAction] = useState<"fork" | "learn" | null>(null);
  const busyRef = useRef(false);
  const busy = busyAction !== null;
  const fork = async ({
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
    const { environmentId } = threadRef;
    const targetThreadId = ThreadId.make(randomUUID());
    const sourceTitle =
      appAtomRegistry.get(environmentThreadShells.threadShellAtom(threadRef))?.title ??
      mNow(msg("Thread"));
    const learningPreset = isLearn ? learningForkPreset(sourceTitle, mNow) : null;
    const title = learningPreset ? learningPreset.title : mNow(msg`${{ title: sourceTitle }} fork`);
    busyRef.current = true;
    setBusyAction(isLearn ? "learn" : "fork");
    impactHaptic();
    try {
      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.forkFromRun, {
        environmentId,
        input: {
          sourceThreadId,
          targetThreadId,
          runId,
          title,
          creationSource: "mobile",
        },
      });
      if (isAtomCommandInterrupted(result)) return;
      if (result._tag !== "Success") {
        void showAlert(
          mNow(msg("Could not confirm fork")),
          mNow(msg("Reconnect and check the thread list before trying again.")),
        );
        return;
      }
      const targetRef = { environmentId, threadId: targetThreadId };
      const ready = await waitForThreadShell(targetRef);
      if (!ready) {
        void showAlert(
          mNow(msg("Fork created")),
          mNow(
            msg(
              "Its thread data did not reach this client. Reconnect and try opening it from the thread list.",
            ),
          ),
        );
        return;
      }
      if (learningPreset !== null) {
        try {
          await Promise.all([waitForComposerDraftsLoaded(), waitForReviewCommentsLoaded()]);
          const draftKey = `${environmentId}:${targetThreadId}`;
          if (isLearningDraftEmpty(draftKey, targetRef)) {
            setComposerDraftText(draftKey, learningPreset.prompt);
          }
        } catch (cause) {
          console.warn("[fork] failed to prefill learning draft", cause);
        }
      }
      // Each thread is its own route here, so losing focus covers switching chats in the split view.
      if (!navigation.isFocused()) return;
      navigation.push("Thread", { environmentId, threadId: targetThreadId, title, subtitle: "" });
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  return { fork, busy, busyAction };
}
