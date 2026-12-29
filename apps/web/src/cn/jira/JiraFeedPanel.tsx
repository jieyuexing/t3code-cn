import { part, plural, useMessages, T, useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLayoutEffect, useRef, useState } from "react";

import { companionTabKey } from "~/browser/companion/companionStore.cn";
import { useNowMinute } from "~/hooks/useNowMinute";
import { Button } from "~/components/ui/button";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { formatCommentAge, type JiraCommentRead, type JiraListProblem } from "./jiraFeed.logic";
import {
  jiraEnvironmentView,
  rememberJiraView,
  retryJiraRead,
  useJiraFeedStore,
  type JiraFeedRow,
} from "./jiraFeedStore";
import { useJiraAssigned } from "./useJiraAssigned";
import { useOpenJiraIssue } from "./useOpenJiraIssue";

function CommentLine(props: {
  readonly read: JiraCommentRead | undefined;
  readonly onRetry: () => void;
}) {
  const { read } = props;
  const gt = useGT();
  const resolve = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  if (read === undefined || read.status === "loading") {
    return (
      <p className="truncate text-xs text-muted-foreground/70">
        <T>Loading the latest comment…</T>
      </p>
    );
  }
  if (read.status === "error") {
    return (
      <p className="flex items-center gap-1.5 text-xs text-destructive-foreground">
        <span className="truncate">
          <T>Could not load comment</T>
        </span>
        <button
          type="button"
          className="shrink-0 underline underline-offset-2"
          onClick={(event) => {
            event.stopPropagation();
            props.onRetry();
          }}
        >
          <T>Retry</T>
        </button>
      </p>
    );
  }
  if (read.latest === null) {
    return (
      <p className="truncate text-xs text-muted-foreground/70">
        <T>No comments</T>
      </p>
    );
  }
  const { author, createdAt, snippet } = read.latest;
  return (
    <p className="truncate text-xs text-muted-foreground">
      <span className="text-foreground/80">{author ?? gt`Unknown author`}</span>
      {` · ${formatCommentAge(createdAt, now, resolve)}`}
      {snippet ? ` · ${snippet}` : ""}
    </p>
  );
}

function EmptyList(props: {
  readonly problem: JiraListProblem | null;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const { problem } = props;
  if (problem === null) {
    return (
      <p className="p-3 text-sm text-muted-foreground">
        <T>No open issues assigned to you.</T>
      </p>
    );
  }
  if (problem.kind === "absent") {
    return (
      <p className="p-3 text-sm text-muted-foreground">
        <T>No projects in this environment link to Jira.</T>
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2 p-3 text-sm">
      <p className="text-destructive-foreground">
        {problem.kind === "unconfigured"
          ? gt`Jira is unconfigured or unavailable`
          : gt`Could not load Jira`}
      </p>
      {problem.messages.map((message) => (
        <p key={message} className="text-xs break-words text-muted-foreground">
          {message}
        </p>
      ))}
      <Button size="sm" variant="outline" onClick={props.onRetry}>
        <T>Retry</T>
      </Button>
    </div>
  );
}

function JiraRow(props: {
  readonly row: JiraFeedRow;
  readonly read: JiraCommentRead | undefined;
  readonly selected: boolean;
  readonly onOpen: (row: JiraFeedRow) => void;
}) {
  const { row, read, selected, onOpen } = props;
  const { entry } = row;
  const priority = entry.labels
    .find(({ name }) => name.startsWith("priority:"))
    ?.name.slice("priority:".length)
    .replaceAll("-", " ");
  return (
    <li
      data-selected={selected ? "true" : undefined}
      className={cn(
        "flex cursor-pointer flex-col gap-0.5 border-b border-border/60 px-3 py-2 hover:bg-accent/50",
        selected && "bg-accent",
      )}
      onClick={() => onOpen(row)}
    >
      <button
        type="button"
        className="truncate text-left text-sm font-medium outline-none focus-visible:underline"
        onClick={(event) => {
          event.stopPropagation();
          onOpen(row);
        }}
      >
        {entry.title}
      </button>
      <CommentLine read={read} onRetry={() => retryJiraRead(row)} />
      <p className="truncate text-xs text-muted-foreground/80">
        {[entry.displayKey, entry.state.name, priority].filter(Boolean).join(" · ")}
      </p>
    </li>
  );
}

/** The signed-in account's open Jira issues, three lines each; opening one loads its page beside the list. */
export function JiraFeedPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null;
  /** Narrow windows show list or page, so opening an issue hands the panel back to the page. */
  readonly onShowPage?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { threadRef, tabId, onShowPage } = props;
  const environmentId = threadRef.environmentId;
  const feed = useJiraAssigned(environmentId);
  const visibleTabKey = tabId ? companionTabKey(threadRef, tabId) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the rail cannot infer from a matching rule whether the browser has room to show this feed
  useLayoutEffect(() => {
    useJiraFeedStore.setState({ visibleTabKey });
    return () => {
      if (useJiraFeedStore.getState().visibleTabKey === visibleTabKey) {
        useJiraFeedStore.setState({ visibleTabKey: null });
      }
    };
  }, [visibleTabKey]);
  const reads = useJiraFeedStore((state) => state.reads);
  const openIssue = useOpenJiraIssue(threadRef, tabId);
  const view = jiraEnvironmentView(environmentId);
  const [selectedId, setSelectedId] = useState(view.selectedId);
  const [openFailure, setOpenFailure] = useState<{
    readonly id: string;
    readonly title: string;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const restoredRef = useRef(false);
  const hasRows = feed.rows.length > 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the scroll offset lives in the DOM and can be restored only after the rows have rendered
  useLayoutEffect(() => {
    if (!hasRows || restoredRef.current) return;
    restoredRef.current = true;
    if (scrollRef.current) scrollRef.current.scrollTop = view.scrollTop;
  }, [hasRows, view.scrollTop]);

  const open = (row: JiraFeedRow) => {
    rememberJiraView(environmentId, { selectedId: row.id });
    setSelectedId(row.id);
    setOpenFailure(null);
    openIssue(row.entry.url).then(
      () => onShowPage?.(),
      () => setOpenFailure({ id: row.id, title: row.entry.displayKey }),
    );
  };

  const body = (() => {
    if (!feed.loaded && feed.error !== null) {
      return (
        <div className="flex flex-col items-start gap-2 p-3 text-sm">
          <p className="text-destructive-foreground">
            <T>Could not load Jira issues</T>
          </p>
          <p className="text-xs text-muted-foreground">{feed.error}</p>
          <Button size="sm" variant="outline" onClick={feed.retry}>
            <T>Retry</T>
          </Button>
        </div>
      );
    }
    if (!feed.loaded) {
      return (
        <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
          <Spinner size="sm" tone="muted" />
          <T>Loading issues assigned to you…</T>
        </p>
      );
    }
    if (!hasRows) return <EmptyList problem={feed.problem} onRetry={feed.refresh} />;
    return (
      <ul>
        {feed.rows.map((row) => (
          <JiraRow
            key={row.id}
            row={row}
            read={reads[row.key]}
            selected={row.id === selectedId}
            onOpen={open}
          />
        ))}
      </ul>
    );
  })();

  return (
    <div className="flex size-full min-h-0 flex-col" data-testid="jira-feed">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <span className="truncate text-xs text-muted-foreground">
          {feed.loaded
            ? gt`${plural({ count: feed.rows.length }, { one: part`Assigned to me · ${{ count: feed.rows.length }} issue`, other: part`Assigned to me · ${{ count: feed.rows.length }} issues` })}`
            : gt`Assigned to me`}
        </span>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt`Refresh`}
          title={gt`Refresh`}
          onClick={feed.refresh}
        >
          <RefreshIcon size="sm" refreshing={feed.isPending} />
        </Button>
      </div>
      {feed.failures.length > 0 ? (
        <p className="shrink-0 border-b border-border px-3 py-1 text-xs text-muted-foreground">
          {" "}
          {gt`Some Jira projects could not be loaded. The list may be incomplete: ${{ failures: feed.failures.join(gt({ context: "separator between Jira project errors" })`; `) }}`}{" "}
        </p>
      ) : null}
      {openFailure !== null ? (
        <p
          role="alert"
          className="shrink-0 border-b border-border px-3 py-1 text-xs text-destructive-foreground"
        >
          {" "}
          {gt`Could not open ${{ title: openFailure.title }}. Click again to retry.`}{" "}
        </p>
      ) : null}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          rememberJiraView(environmentId, { scrollTop: event.currentTarget.scrollTop });
        }}
      >
        {body}
      </div>
    </div>
  );
}
