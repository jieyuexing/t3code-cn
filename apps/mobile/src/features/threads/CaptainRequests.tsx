import { useAtomValue } from "@effect/atom-react";
import {
  captainRequestRow,
  captainRequestText,
  isCaptainsOwn,
  pickCaptainRequest,
  type CaptainRequest,
} from "@t3tools/client-runtime/state/captain";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  childPendingSourceLabel,
  childPendingTitle,
  mergeCaptainPendingEntries,
  resolveCaptainOverlaySelection,
  type CaptainMountedSelection,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View, type ColorValue } from "react-native";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  type DerivedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  captainRequestsAtom,
  readOnlyCaptainPendingItemsAtom,
  shownCaptainRequestAtom,
} from "../../state/threads";
import {
  ChildApproval,
  ChildDismissQuestion,
  ChildQuestionBody,
  mountedChildPendingItemsAtom,
  OpenOriginalThreadSummary,
  PendingHeaderButton,
} from "./ChildThreadApprovals";
import { LinkRequestCard } from "./LinkRequestCard";
import { QuestionText } from "./PendingUserInputCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

type InputFocusChange = (focused: boolean) => void;

function RequestBody(props: {
  readonly request: CaptainRequest;
  readonly maxHeight: DerivedValue<number>;
  readonly iconColor: ColorValue;
  readonly onInputFocusChange: InputFocusChange;
}) {
  const gt = useGT();
  const m = useMessages();
  const { iconColor } = props;
  const staleNote = gt`Its session ended before you answered. Ask the captain to pick it up again.`;
  const { request } = props;
  const { environmentId, id: threadId } = request.thread;
  if (request.kind === "question") {
    return (
      <ChildQuestionBody
        thread={request.thread}
        question={request.question}
        maxHeight={props.maxHeight}
        staleNote={staleNote}
        onInputFocusChange={props.onInputFocusChange}
      />
    );
  }
  return (
    <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
      {request.kind === "approval" ? (
        <ChildApproval
          entry={{ thread: { environmentId, threadId }, approval: request.approval }}
          staleNote={staleNote}
        />
      ) : request.kind === "secret" ? (
        <SecretRequestCard
          environmentId={environmentId}
          projectedItem={captainRequestRow(request)}
          iconColor={iconColor}
        />
      ) : request.kind === "link" ? (
        <LinkRequestCard
          environmentId={environmentId}
          projectedItem={captainRequestRow(request)}
          iconColor={iconColor}
        />
      ) : (
        <View className="rounded-[20px] border border-border bg-card-alt p-4">
          <QuestionText
            markdown={captainRequestText(request, m)}
            environmentId={environmentId}
            threadId={threadId}
            workspaceRoot={request.thread.worktreePath}
            setDirection={undefined}
            preserveSoftBreaks
          />
        </View>
      )}
    </ScrollView>
  );
}

/**
 * Everything a captain's threads need from the user, one at a time above its composer, so nobody
 * has to open a thread to unblock it. Directly mounted children show as open-only summaries so
 * they stay visible without auto-takeover or impersonation.
 */
export function CaptainRequests(props: {
  readonly threadRef: ScopedThreadRef;
  readonly maxHeight: DerivedValue<number>;
  readonly iconColor: ColorValue;
  readonly onInputFocusChange: InputFocusChange;
}) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenLinkedThread();
  const { maxHeight } = props;
  const captainRequests = useAtomValue(captainRequestsAtom(props.threadRef));
  const captainShown = useAtomValue(shownCaptainRequestAtom(props.threadRef));
  const mountedItems = useAtomValue(mountedChildPendingItemsAtom(props.threadRef));
  const readOnlyItems = useAtomValue(readOnlyCaptainPendingItemsAtom(props.threadRef));
  const entries = mergeCaptainPendingEntries(captainRequests, [...readOnlyItems, ...mountedItems]);
  const [mountedSelection, setMountedSelection] = useState<CaptainMountedSelection | null>(null);
  // The composer keeps its place below the card, and part of the chat stays readable above it.
  const cardMaxHeight = useDerivedValue(() => Math.max(160, maxHeight.value - 140));
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: cardMaxHeight.value }));
  const { index, entry, folded } = resolveCaptainOverlaySelection(
    entries,
    captainShown,
    mountedSelection,
  );
  if (entry === undefined) return null;

  const pick = (next: number, fold = false) => {
    const target = entries[next];
    if (!target) return;
    if (target.entryKind === "open" && target.item.source === "mounted") {
      setMountedSelection({
        key: target.key,
        folded: fold,
        baseCaptainKey: captainShown.key ?? captainShown.request?.key,
        baseCaptainFolded: captainShown.folded,
      });
      return;
    }
    setMountedSelection(null);
    const key =
      next === index &&
      target.entryKind === "open" &&
      threadKey(target.item.thread) === captainShown.threadKey
        ? (captainShown.key ?? target.key)
        : target.key;
    pickCaptainRequest(appAtomRegistry, props.threadRef, key, fold);
  };

  const own = entry.entryKind === "captain" && isCaptainsOwn(entry.request, props.threadRef);
  const title =
    entry.entryKind === "open"
      ? childPendingTitle(entry.item, m)
      : own
        ? gt`Captain`
        : entry.request.thread.title;
  const openTarget = () =>
    entry.entryKind === "open"
      ? openThread({
          environmentId: String(entry.item.thread.environmentId),
          threadId: String(entry.item.thread.threadId),
        })
      : openThread({
          environmentId: String(entry.request.thread.environmentId),
          threadId: String(entry.request.thread.id),
        });

  return (
    <View className="mx-3.5 mt-1 mb-2">
      <View className="min-h-9 flex-row items-center gap-1">
        <Pressable
          accessibilityRole={own ? "header" : "button"}
          accessibilityLabel={gt`${{ title }} needs you`}
          accessibilityHint={own ? undefined : gt`Opens this agent's thread`}
          disabled={own}
          className="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-60"
          onPress={openTarget}
        >
          <SymbolView
            name="questionmark.circle.fill"
            size={15}
            tintColorClassName="accent-warning-foreground"
            type="monochrome"
          />
          {entry.entryKind === "open" ? (
            <Text
              numberOfLines={1}
              className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-sans text-xs text-foreground-muted"
            >
              {childPendingSourceLabel(entry.item.source, m)}
            </Text>
          ) : null}
          <Text numberOfLines={1} className="min-w-0 shrink font-t3-bold text-sm text-foreground">
            {title}
          </Text>
        </Pressable>
        {entries.length > 1 ? (
          <>
            <PendingHeaderButton
              icon="chevron.left"
              label={gt`Previous request`}
              disabled={index === 0}
              onPress={() => pick(index - 1)}
            />
            <Text className="font-sans text-sm tabular-nums text-foreground-muted">
              {gt({
                context: "position in a list, such as 1 of 3",
              })`${{ position: String(index + 1) }} of ${{ count: String(entries.length) }}`}
            </Text>
            <PendingHeaderButton
              icon="chevron.right"
              label={gt`Next request`}
              disabled={index === entries.length - 1}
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
        {entry.entryKind === "captain" &&
        entry.request.kind === "question" &&
        entry.request.question.dismissible ? (
          <ChildDismissQuestion
            key={entry.key}
            thread={entry.request.thread}
            question={entry.request.question}
          />
        ) : null}
      </View>
      {folded ? null : (
        <Animated.View style={heightStyle} className="overflow-hidden">
          {entry.entryKind === "open" ? (
            <OpenOriginalThreadSummary item={entry.item} onOpen={openTarget} />
          ) : (
            <RequestBody
              key={entry.key}
              request={entry.request}
              maxHeight={cardMaxHeight}
              iconColor={props.iconColor}
              onInputFocusChange={props.onInputFocusChange}
            />
          )}
        </Animated.View>
      )}
    </View>
  );
}
