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
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { dismissUserInput, respondingRequestsAtom } from "../../state/threadRequests.ts";
import {
  captainRequestsAtom,
  readOnlyCaptainPendingItemsAtom,
  shownCaptainRequestAtom,
} from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { SecretRequestCard } from "./AgentRequestCards.tsx";
import {
  mountedChildPendingItemsAtom,
  OpenOriginalThreadSummary,
  PendingHeaderButton,
} from "./ChildThreadApprovals.tsx";
import { LinkRequestCard } from "./LinkRequestCard.tsx";
import { MessageMarkdown } from "./MessageMarkdown.tsx";
import { Card, PendingApprovalCard, PendingUserInputCard } from "./RequestCards.tsx";

function RequestBody({ request }: { readonly request: CaptainRequest }) {
  const m = useMessages();
  const { environmentId, id: threadId } = request.thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const threadRef = { environmentId, threadId };
  const staleNote = m(
    msg("Its session ended before you answered. Ask the captain to pick it up again."),
  );
  switch (request.kind) {
    case "question":
      return (
        <PendingUserInputCard
          threadRef={threadRef}
          request={request.question}
          canOperate={canOperate}
          onStop={null}
          composerShowsStop
          embedded
          staleNote={staleNote}
        />
      );
    case "approval":
      return (
        <PendingApprovalCard
          threadRef={threadRef}
          approval={request.approval}
          canOperate={canOperate}
          staleNote={staleNote}
        />
      );
    case "secret":
      return (
        <SecretRequestCard
          environmentId={environmentId}
          projectedItem={captainRequestRow(request)}
        />
      );
    case "link":
      return (
        <LinkRequestCard environmentId={environmentId} projectedItem={captainRequestRow(request)} />
      );
    case "action":
      return (
        <Card>
          <MessageMarkdown threadRef={threadRef} text={captainRequestText(request, m)} />
        </Card>
      );
  }
}

/**
 * apps/mobile's CaptainRequests: what a captain's threads need from the user, one at a time.
 * Directly mounted children show as open-only summaries without auto-takeover or impersonation.
 */
export function CaptainRequests(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenThread: (threadRef: ScopedThreadRef, title: string) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const captainRequests = useAtomValue(captainRequestsAtom(props.threadRef));
  const captainShown = useAtomValue(shownCaptainRequestAtom(props.threadRef));
  const mountedItems = useAtomValue(mountedChildPendingItemsAtom(props.threadRef));
  const inFlight = useAtomValue(respondingRequestsAtom);
  const readOnlyItems = useAtomValue(readOnlyCaptainPendingItemsAtom(props.threadRef));
  const entries = mergeCaptainPendingEntries(captainRequests, [...readOnlyItems, ...mountedItems]);
  const [mountedSelection, setMountedSelection] = useState<CaptainMountedSelection | null>(null);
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
        ? m(msg("Captain"))
        : entry.request.thread.title;
  const targetRef =
    entry.entryKind === "open"
      ? entry.item.thread
      : { environmentId: entry.request.thread.environmentId, threadId: entry.request.thread.id };
  const dismissibleQuestion =
    entry.entryKind === "captain" &&
    entry.request.kind === "question" &&
    entry.request.question.dismissible
      ? entry.request.question
      : null;
  const responding =
    dismissibleQuestion !== null && inFlight[dismissibleQuestion.requestId] === true;
  const openTarget = () => props.onOpenThread(targetRef, title);

  return (
    <View layout={{ gap: 4 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", minHeight: 36, paddingLeft: 4 }}>
        <Pressable
          disabled={own}
          onPress={openTarget}
          layout={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}
        >
          <Icon name="questionmark.circle.fill" size={15} color={theme.warningForeground} />
          {entry.entryKind === "open" ? (
            <Text fontSize={11} color={theme.muted} numberOfLines={1} layout={{ flexShrink: 0 }}>
              {childPendingSourceLabel(entry.item.source, m)}
            </Text>
          ) : null}
          <Text
            fontSize={13}
            fontWeight="bold"
            color={theme.foreground}
            numberOfLines={1}
            layout={{ flexShrink: 1, minWidth: 0 }}
          >
            {title}
          </Text>
        </Pressable>
        {entries.length > 1 ? (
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
                })`${{ position: String(index + 1) }} of ${{ count: String(entries.length) }}`,
              )}
            </Text>
            <PendingHeaderButton
              icon="chevron.right"
              label={m(msg("Next request"))}
              disabled={index === entries.length - 1}
              onPress={() => pick(index + 1)}
            />
          </>
        ) : null}
        <PendingHeaderButton
          icon={folded ? "chevron.up" : "chevron.down"}
          label={folded ? m(msg("Show the request")) : m(msg("Hide the request"))}
          onPress={() => pick(index, !folded)}
        />
        {dismissibleQuestion !== null ? (
          <PendingHeaderButton
            icon="xmark"
            label={m(msg("Dismiss without answering"))}
            disabled={responding}
            onPress={() => void dismissUserInput(targetRef, dismissibleQuestion)}
          />
        ) : null}
      </View>
      {folded ? null : entry.entryKind === "open" ? (
        <OpenOriginalThreadSummary item={entry.item} onOpen={openTarget} />
      ) : (
        <RequestBody key={entry.key} request={entry.request} />
      )}
    </View>
  );
}
