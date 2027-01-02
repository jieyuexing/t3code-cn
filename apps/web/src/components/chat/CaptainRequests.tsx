import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type CaptainRequest,
  captainRequestText,
  isCaptainsOwn,
  pickCaptainRequest,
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
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { use, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  captainRequestsAtom,
  readOnlyCaptainPendingItemsAtom,
  shownCaptainRequestAtom,
} from "~/state/threads";
import { textDirection } from "~/textDirection";

import ChatMarkdown from "../ChatMarkdown";
import { CircleHelpFilledIcon } from "../Icons";
import { Button, InlineButton } from "../ui/button";
import { BackgroundThreadContext } from "./backgroundThread";
import {
  ChildApprovalBody,
  ChildQuestionActions,
  ChildQuestionBody,
  mountedChildPendingItemsAtom,
  OpenOriginalThreadSummary,
} from "./ChildThreadApprovals";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";

/** Moves the keyboard to the card once the request just picked is drawn. */
export const focusCaptainRequest = (view: Document) =>
  void requestAnimationFrame(() =>
    view
      .querySelector<HTMLElement>(
        "[data-captain-requests] :is([aria-pressed], input, textarea, footer button)",
      )
      ?.focus(),
  );

function RequestBody(props: {
  readonly request: CaptainRequest;
  readonly onAskCaptain: (thread: ScopedThreadRef, title: string) => void;
}) {
  const m = useMessages();
  const { request } = props;
  const { thread } = request;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const staleNote = (
    <T>
      Its session ended before you answered.{" "}
      <InlineButton onClick={() => props.onAskCaptain(threadRef, thread.title)}>
        Ask the captain to pick it up again
      </InlineButton>
    </T>
  );
  switch (request.kind) {
    case "question":
      return (
        <ChildQuestionBody thread={thread} question={request.question} staleNote={staleNote} />
      );
    case "approval":
      return (
        <div className="px-4 pt-1 pb-3 text-xs">
          <ChildApprovalBody
            entry={{ thread: threadRef, approval: request.approval }}
            staleNote={staleNote}
          />
        </div>
      );
    case "secret":
      return (
        <div className="px-4 pb-3">
          <SecretRequestCard
            environmentId={thread.environmentId}
            item={request.item}
            visibility="local"
          />
        </div>
      );
    case "link":
      return (
        <div className="px-4 pb-3">
          <LinkRequestCard
            environmentId={thread.environmentId}
            item={request.item}
            visibility="local"
          />
        </div>
      );
    case "action":
      return (
        <ChatMarkdown
          text={captainRequestText(request, m)}
          cwd={thread.worktreePath ?? undefined}
          threadRef={threadRef}
          className="px-4 pt-1 pb-3 text-foreground/85"
        />
      );
  }
}

/**
 * Everything a captain's threads need from the user, one at a time above its composer, so nobody
 * has to open a thread to unblock it. Directly mounted children show as open-only summaries so
 * they stay visible without auto-takeover or impersonation.
 */
export function CaptainRequests(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
  readonly onAskCaptain: (thread: ScopedThreadRef, title: string) => void;
  /** The captain's own question has the number keys. */
  readonly quietKeys: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const captainRequests = useAtomValue(captainRequestsAtom(props.threadRef));
  const captainShown = useAtomValue(shownCaptainRequestAtom(props.threadRef));
  const mountedItems = useAtomValue(mountedChildPendingItemsAtom(props.threadRef));
  const readOnlyItems = useAtomValue(readOnlyCaptainPendingItemsAtom(props.threadRef));
  const entries = mergeCaptainPendingEntries(captainRequests, [...readOnlyItems, ...mountedItems]);
  const [mountedSelection, setMountedSelection] = useState<CaptainMountedSelection | null>(null);
  const { index, entry, folded } = resolveCaptainOverlaySelection(
    entries,
    captainShown,
    mountedSelection,
  );
  const inBackground = use(BackgroundThreadContext);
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
      ? props.onOpenThread(entry.item.thread)
      : props.onOpenThread(
          scopeThreadRef(entry.request.thread.environmentId, entry.request.thread.id),
        );

  return (
    <section
      data-captain-requests
      aria-label={gt`${{ title }} needs you`}
      className="mb-2 flex max-h-96 flex-col overflow-y-auto rounded-xl border border-warning/40 bg-card"
    >
      <header className="flex min-h-9 items-center gap-1.5 ps-3.5 pe-2 py-1 text-xs">
        <CircleHelpFilledIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
        {entry.entryKind === "open" ? (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
            {childPendingSourceLabel(entry.item.source, m)}
          </span>
        ) : null}
        <span className="flex min-w-0 flex-1 px-0.5">
          {own ? (
            <span className="truncate font-medium text-foreground">{title}</span>
          ) : (
            <InlineButton onClick={openTarget}>
              <span className="truncate" dir={textDirection(title)}>
                {title}
              </span>
            </InlineButton>
          )}
        </span>
        {entries.length > 1 ? (
          <span className="flex shrink-0 items-center text-muted-foreground tabular-nums">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Previous request`}
              disabled={index === 0}
              onClick={() => pick(index - 1)}
            >
              <ChevronLeftIcon className="rtl:rotate-180" />
            </Button>
            {gt({
              context: "position in a list, such as 1 of 3",
            })`${{ position: String(index + 1) }} of ${{ count: String(entries.length) }}`}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Next request`}
              disabled={index === entries.length - 1}
              onClick={() => pick(index + 1)}
            >
              <ChevronRightIcon className="rtl:rotate-180" />
            </Button>
          </span>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={folded ? gt`Show the request` : gt`Hide the request`}
          aria-expanded={!folded}
          onClick={() => pick(index, !folded)}
        >
          <ChevronDownIcon className={folded ? "rotate-180" : undefined} />
        </Button>
        {entry.entryKind === "captain" && entry.request.kind === "question" ? (
          <ChildQuestionActions
            key={entry.key}
            thread={entry.request.thread}
            question={entry.request.question}
          />
        ) : null}
      </header>
      {folded ? null : (
        <BackgroundThreadContext value={inBackground || props.quietKeys}>
          {entry.entryKind === "open" ? (
            <OpenOriginalThreadSummary item={entry.item} onOpen={openTarget} />
          ) : (
            <RequestBody
              key={entry.key}
              request={entry.request}
              onAskCaptain={props.onAskCaptain}
            />
          )}
        </BackgroundThreadContext>
      )}
    </section>
  );
}
