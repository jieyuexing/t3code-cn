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
  type PickedPendingItem,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useState } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { researchHiddenKeysAtom, researchListedAtom } from "../../state/researchVisibility.cn.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { dismissUserInput, respondingRequestsAtom } from "../../state/threadRequests.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  pendingRequestConnectionPhaseAtom,
} from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Card, PendingApprovalCard, PendingUserInputCard } from "./RequestCards.tsx";

const NOOP_SELECT = () => {};

export const mountedChildPendingItemsAtom = createMountedChildPendingItemsAtom({
  threadShellsAtom: environmentThreadShells.threadShellsAtom,
  visibleThreadShellsAtom: environmentThreadShells.visibleThreadShellsAtom,
  listedThreadShellsAtom: researchListedAtom,
  hiddenThreadKeysAtom: researchHiddenKeysAtom,
});

const childThreadPendingItemsAtom = createChildThreadPendingItemsAtom({
  childPendingThreadsAtom: environmentThreadShells.childPendingThreadsAtom,
  connectionPhaseAtom: pendingRequestConnectionPhaseAtom,
  mountedChildPendingItemsAtom,
  visibleThreadShellsAtom: environmentThreadShells.visibleThreadShellsAtom,
  hiddenThreadKeysAtom: researchHiddenKeysAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});

export function PendingHeaderButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <View layout={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}>
      <Icon name={props.icon} size={14} color={props.disabled ? theme.iconSubtle : theme.icon} />
      {props.disabled ? null : (
        <MenuOverlay
          items={[]}
          onSelect={NOOP_SELECT}
          accessibilityTitle={props.label}
          onPress={props.onPress}
        />
      )}
    </View>
  );
}

export function OpenOriginalThreadSummary(props: {
  readonly item: Extract<ChildPendingItem, { readonly openOnly: true }>;
  readonly onOpen: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <Card>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text fontSize={14} color={theme.muted} numberOfLines={0} layout={{ flex: 1 }}>
          {childPendingKindLabel(props.item.kind, m)}
        </Text>
        <Button tone="secondary" label={m(msg("Open thread"))} compact onPress={props.onOpen} />
      </View>
    </Card>
  );
}

function ChildPendingBody(props: {
  readonly item: Extract<ChildPendingItem, { readonly openOnly: false }>;
}) {
  const m = useMessages();
  const { item } = props;
  const canOperate = useEnvironmentScope(item.thread.environmentId, AuthOrchestrationOperateScope);
  const staleNote = m(msg("Provider process is gone. Open the thread to respond."));
  if (item.kind === "question") {
    return (
      <PendingUserInputCard
        threadRef={item.thread}
        request={item.question}
        canOperate={canOperate}
        onStop={null}
        composerShowsStop
        embedded
        staleNote={staleNote}
      />
    );
  }
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="never"
      isNestedScrollingEnabled
      layout={{ maxHeight: 280 }}
    >
      <ScrollViewContent>
        <PendingApprovalCard
          threadRef={item.thread}
          approval={item.approval}
          canOperate={canOperate}
          staleNote={staleNote}
        />
      </ScrollViewContent>
    </ScrollView>
  );
}

/**
 * Bubbles pending requests from visible delegated and directly mounted child threads into the
 * parent thread above its composer. Mounted children are always open-only summaries.
 */
export function ChildThreadApprovals(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenThread: (threadRef: ScopedThreadRef, title: string) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const items = useAtomValue(childThreadPendingItemsAtom(props.threadRef));
  const inFlight = useAtomValue(respondingRequestsAtom);
  const ownerPending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(props.threadRef));
  const ownerShell = useAtomValue(environmentThreadShells.threadShellAtom(props.threadRef));
  const ownerKey = `${props.threadRef.environmentId}\u0000${props.threadRef.threadId}`;
  const [pickedByOwner, setPickedByOwner] = useState<Readonly<Record<string, PickedPendingItem>>>(
    {},
  );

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
  const title = childPendingTitle(item, m);
  const openItemThread = () => props.onOpenThread(item.thread, title);
  const responding =
    !item.openOnly && item.kind === "question" && inFlight[item.question.requestId] === true;
  const headerTitle = (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
      <Icon name="questionmark.circle.fill" size={15} color={theme.warningForeground} />
      <Text fontSize={11} color={theme.muted} numberOfLines={1} layout={{ flexShrink: 0 }}>
        {childPendingSourceLabel(item.source, m)}
      </Text>
      <Text
        fontSize={13}
        fontWeight="bold"
        color={theme.foreground}
        numberOfLines={1}
        layout={{ flexShrink: 1, minWidth: 0 }}
      >
        {title}
      </Text>
    </View>
  );

  return (
    <View layout={{ gap: 4 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", minHeight: 36, paddingLeft: 4 }}>
        <Pressable onPress={openItemThread} layout={{ flex: 1, minWidth: 0 }}>
          {headerTitle}
        </Pressable>
        {items.length > 1 ? (
          <>
            <PendingHeaderButton
              icon="chevron.left"
              label={m(msg("Previous request"))}
              disabled={index === 0}
              onPress={() => pick(index - 1)}
            />
            <Text fontSize={13} color={theme.muted}>
              {m(
                msg({
                  context: "position in a list, such as 1 of 3",
                })`${{ position: String(index + 1) }} of ${{ count: String(items.length) }}`,
              )}
            </Text>
            <PendingHeaderButton
              icon="chevron.right"
              label={m(msg("Next request"))}
              disabled={index === items.length - 1}
              onPress={() => pick(index + 1)}
            />
          </>
        ) : null}
        <PendingHeaderButton
          icon={folded ? "chevron.up" : "chevron.down"}
          label={folded ? m(msg("Show the request")) : m(msg("Hide the request"))}
          onPress={() => pick(index, !folded)}
        />
        {!item.openOnly && item.kind === "question" && item.question.dismissible ? (
          <PendingHeaderButton
            icon="xmark"
            label={m(msg("Dismiss without answering"))}
            disabled={responding}
            onPress={() => void dismissUserInput(item.thread, item.question)}
          />
        ) : null}
      </View>
      {!folded &&
        (item.openOnly ? (
          <OpenOriginalThreadSummary key={item.key} item={item} onOpen={openItemThread} />
        ) : (
          <ChildPendingBody key={item.key} item={item} />
        ))}
    </View>
  );
}
