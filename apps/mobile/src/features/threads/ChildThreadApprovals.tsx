import { useAtomValue } from "@effect/atom-react";
import {
  childPendingKindLabel,
  childPendingSourceLabel,
  childPendingTitle,
  createChildThreadPendingItemsAtom,
  createMountedChildPendingItemsAtom,
  hasOwnBlockingPending,
  selectShownPendingItem,
  type ChildPendingItem,
  type ThreadPendingApproval,
  type PendingThreadRequests,
  type PickedPendingItem,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Atom from "effect/reactivity/Atom";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  type DerivedValue,
} from "react-native-reanimated";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  pendingRequestConnectionPhaseAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadRequests } from "../../state/use-selected-thread-requests";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { PendingUserInputBody } from "./PendingUserInputCard";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

type InputFocusChange = (focused: boolean) => void;

const NO_PENDING_REQUESTS_ATOM = Atom.make<PendingThreadRequests | null>(null);
const NO_THREAD_SHELL_ATOM = Atom.make<null>(null);

export const mountedChildPendingItemsAtom = createMountedChildPendingItemsAtom({
  threadShellsAtom: environmentThreadShells.threadShellsAtom,
  visibleThreadShellsAtom: environmentThreadShells.visibleThreadShellsAtom,
  listedThreadShellsAtom: environmentThreadShells.navigationThreadShellsAtom,
});

const childThreadPendingItemsAtom = createChildThreadPendingItemsAtom({
  childPendingThreadsAtom: environmentThreadShells.childPendingThreadsAtom,
  connectionPhaseAtom: pendingRequestConnectionPhaseAtom,
  mountedChildPendingItemsAtom,
  visibleThreadShellsAtom: environmentThreadShells.visibleThreadShellsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});

export interface ChildQuestionTarget {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly worktreePath: string | null;
  readonly modelSelection: ModelSelection;
}

/** One child thread's approval, answered from where the user is. */
export function ChildApproval({
  entry,
  staleNote,
}: {
  entry: { readonly thread: ScopedThreadRef; readonly approval: ThreadPendingApproval };
  staleNote?: string;
}) {
  const gt = useGT();
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <View className="gap-2">
      <PendingApprovalCard
        staleNote={staleNote}
        environmentId={entry.thread.environmentId}
        canOperateThread={canRespond}
        approval={entry.approval}
        respondingApprovalId={responding ? entry.approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (!canRespond || responding || entry.approval.responseCapability !== "live") return;
          setResponding(true);
          setError(null);
          const result = await respond({
            environmentId: entry.thread.environmentId,
            input: { threadId: entry.thread.threadId, requestId, decision },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const failure = squashAtomCommandFailure(result);
            setError(
              failure instanceof Error ? failure.message : gt`Failed to submit approval decision.`,
            );
          }
          setResponding(false);
          return result;
        }}
      />
      {error !== null ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

export function ChildQuestionBody(props: {
  readonly thread: ChildQuestionTarget;
  readonly question: ThreadPendingUserInput;
  readonly maxHeight: DerivedValue<number>;
  readonly staleNote: string;
  readonly onInputFocusChange?: InputFocusChange;
}) {
  const { thread, question } = props;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const requests = useThreadRequests(thread, { approvals: [], userInputs: [question] });
  return (
    <View className="shrink gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
      <PendingUserInputBody
        environmentId={thread.environmentId}
        threadId={thread.id}
        workspaceRoot={thread.worktreePath}
        canOperateThread={canOperate}
        pendingUserInput={question}
        maxHeight={props.maxHeight}
        showHeaders={false}
        staleNote={props.staleNote}
        onInputFocusChange={props.onInputFocusChange}
        drafts={requests.activePendingUserInputDrafts}
        answers={requests.activePendingUserInputAnswers}
        respondingUserInputId={requests.respondingUserInputId}
        onSelectOption={requests.onSelectUserInputOption}
        onChangeCustomAnswer={requests.onChangeUserInputCustomAnswer}
        onSubmit={requests.onSubmitUserInput}
      />
    </View>
  );
}

export function PendingHeaderButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled === true, expanded: props.expanded }}
      disabled={props.disabled}
      hitSlop={4}
      onPress={props.onPress}
      className="size-9 items-center justify-center active:opacity-60"
    >
      <SymbolView
        name={props.icon}
        size={14}
        tintColorClassName={props.disabled ? "accent-icon-subtle" : "accent-icon"}
        type="monochrome"
      />
    </Pressable>
  );
}

export function ChildDismissQuestion({
  thread,
  question,
}: {
  readonly thread: Pick<ChildQuestionTarget, "environmentId" | "id">;
  readonly question: ThreadPendingUserInput;
}) {
  const gt = useGT();
  const { environmentId, id: threadId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, "thread user input dismissal");
  const [dismissing, setDismissing] = useState(false);
  return (
    <PendingHeaderButton
      icon="xmark"
      label={gt`Dismiss without answering`}
      disabled={dismissing || !canOperate}
      onPress={() => {
        setDismissing(true);
        void dismiss({
          environmentId,
          input: { threadId, requestId: question.requestId },
        }).then(() => setDismissing(false));
      }}
    />
  );
}

export function OpenOriginalThreadSummary({
  item,
  onOpen,
}: {
  readonly item: Extract<ChildPendingItem, { readonly openOnly: true }>;
  readonly onOpen: () => void;
}) {
  const m = useMessages();
  return (
    <View className="flex-row items-center gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <AppText className="min-w-0 flex-1 font-sans text-sm text-foreground-muted">
        {childPendingKindLabel(item.kind, m)}
      </AppText>
      <Button tone="secondary" size="compact" label={m(msg("Open thread"))} onPress={onOpen} />
    </View>
  );
}

export function ChildThreadApprovals({
  threadRef,
  maxHeight,
  onInputFocusChange,
}: {
  threadRef: ScopedThreadRef | null;
  maxHeight: DerivedValue<number>;
  onInputFocusChange: InputFocusChange;
}) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenLinkedThread();
  const items = useAtomValue(childThreadPendingItemsAtom(threadRef));
  const ownerPending = useAtomValue(
    threadRef ? environmentThreadDetails.pendingRequestsAtom(threadRef) : NO_PENDING_REQUESTS_ATOM,
  );
  const ownerShell = useAtomValue(
    threadRef ? environmentThreadShells.threadShellAtom(threadRef) : NO_THREAD_SHELL_ATOM,
  );
  const ownerKey = threadRef ? `${threadRef.environmentId}\u0000${threadRef.threadId}` : "";
  const [pickedByOwner, setPickedByOwner] = useState<Readonly<Record<string, PickedPendingItem>>>(
    {},
  );
  const cardMaxHeight = useDerivedValue(() => Math.max(160, Math.min(280, maxHeight.value / 2)));
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: cardMaxHeight.value }));

  const ownerHasBlocking = hasOwnBlockingPending(ownerPending, ownerShell);
  const { index, item, folded } = selectShownPendingItem(
    items,
    pickedByOwner[ownerKey],
    ownerHasBlocking,
  );
  if (item === undefined) return null;

  const pick = (next: number, fold = false) => {
    const target = items[next];
    if (!target) return;
    setPickedByOwner((current) => ({
      ...current,
      [ownerKey]: { key: target.key, folded: fold },
    }));
  };
  const openItemThread = () =>
    openThread({
      environmentId: String(item.thread.environmentId),
      threadId: String(item.thread.threadId),
    });
  const sourceLabel = childPendingSourceLabel(item.source, m);
  const title = childPendingTitle(item, m);
  const staleNote = gt`Provider process is gone. Open the thread to respond.`;

  return (
    <View className="mx-3.5 mt-1 mb-2">
      <View className="min-h-9 flex-row items-center gap-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${{ title }} needs you`}
          accessibilityHint={gt`Opens this agent's thread`}
          className="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-60"
          onPress={openItemThread}
        >
          <SymbolView
            name="questionmark.circle.fill"
            size={15}
            tintColorClassName="accent-warning-foreground"
            type="monochrome"
          />
          <AppText
            numberOfLines={1}
            className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-sans text-xs text-foreground-muted"
          >
            {sourceLabel}
          </AppText>
          <AppText
            numberOfLines={1}
            className="min-w-0 shrink font-t3-bold text-sm text-foreground"
          >
            {title}
          </AppText>
        </Pressable>
        {items.length > 1 ? (
          <>
            <PendingHeaderButton
              icon="chevron.left"
              label={gt`Previous request`}
              disabled={index === 0}
              onPress={() => pick(index - 1)}
            />
            <AppText className="font-sans text-sm tabular-nums text-foreground-muted">
              {gt({
                context: "position in a list, such as 1 of 3",
              })`${{ position: String(index + 1) }} of ${{ count: String(items.length) }}`}
            </AppText>
            <PendingHeaderButton
              icon="chevron.right"
              label={gt`Next request`}
              disabled={index === items.length - 1}
              onPress={() => pick(index + 1)}
            />
          </>
        ) : null}
        <PendingHeaderButton
          icon={folded ? "chevron.up" : "chevron.down"}
          label={folded ? gt`Show the request` : gt`Hide the request`}
          expanded={!folded}
          onPress={() => pick(index, !folded)}
        />
        {!item.openOnly && item.kind === "question" && item.question.dismissible ? (
          <ChildDismissQuestion
            key={item.key}
            thread={{ environmentId: item.thread.environmentId, id: item.thread.threadId }}
            question={item.question}
          />
        ) : null}
      </View>
      {folded ? null : (
        <Animated.View style={heightStyle} className="overflow-hidden">
          {!item.openOnly && item.kind === "question" ? (
            <ChildQuestionBody
              key={item.key}
              thread={{
                environmentId: item.thread.environmentId,
                id: item.thread.threadId,
                worktreePath: item.worktreePath,
                modelSelection: item.modelSelection,
              }}
              question={item.question}
              maxHeight={cardMaxHeight}
              staleNote={staleNote}
              onInputFocusChange={onInputFocusChange}
            />
          ) : (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
              style={{ flexShrink: 1 }}
            >
              {item.openOnly ? (
                <OpenOriginalThreadSummary item={item} onOpen={openItemThread} />
              ) : (
                <ChildApproval
                  key={item.key}
                  entry={{ thread: item.thread, approval: item.approval }}
                  staleNote={staleNote}
                />
              )}
            </ScrollView>
          )}
        </Animated.View>
      )}
    </View>
  );
}
