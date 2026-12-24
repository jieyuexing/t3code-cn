import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { IssueListEntry } from "@t3tools/contracts/issue";
import { create } from "zustand";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { issueEnvironment } from "~/state/issues";

import {
  JIRA_COMMENT_PAGE_LIMIT,
  JIRA_DETAIL_CONCURRENCY,
  latestComment,
  nextToRead,
  type JiraCommentRead,
  type JiraLatestComment,
} from "./jiraFeed.logic";

export interface JiraFeedRow {
  readonly key: string;
  /** Names the issue itself, so a selection survives its `updatedAt` moving on. */
  readonly id: string;
  readonly entry: IssueListEntry;
}

interface JiraFeedState {
  readonly visibleTabKey: string | null;
  readonly reads: Readonly<Record<string, JiraCommentRead>>;
}

export const useJiraFeedStore = create<JiraFeedState>()(() => ({ reads: {}, visibleTabKey: null }));

interface JiraEnvironmentView {
  readonly selectedId: string | null;
  readonly scrollTop: number;
}

const views = new Map<EnvironmentId, JiraEnvironmentView>();
const NO_VIEW: JiraEnvironmentView = { selectedId: null, scrollTop: 0 };

/** Kept per environment so the list comes back as it was left; scrolling must not re-render anything. */
export function jiraEnvironmentView(environmentId: EnvironmentId): JiraEnvironmentView {
  return views.get(environmentId) ?? NO_VIEW;
}

export function rememberJiraView(
  environmentId: EnvironmentId,
  patch: Partial<JiraEnvironmentView>,
) {
  views.set(environmentId, { ...jiraEnvironmentView(environmentId), ...patch });
}

function setRead(key: string, read: JiraCommentRead | undefined) {
  useJiraFeedStore.setState((state) => {
    const reads = { ...state.reads };
    if (read === undefined) delete reads[key];
    else reads[key] = read;
    return { reads };
  });
}

/** One environment's reading session; leaving the environment aborts it so its slots free at once. */
interface Session {
  readonly environmentId: EnvironmentId;
  rows: ReadonlyArray<JiraFeedRow>;
  readonly controller: AbortController;
  readonly inflight: Set<string>;
}

let current: Session | null = null;

async function readLatest(
  session: Session,
  entry: IssueListEntry,
): Promise<JiraLatestComment | null | "error"> {
  const { environmentId } = session;
  const { signal } = session.controller;
  const input = {
    projectId: entry.projectId,
    tracker: entry.tracker,
    host: entry.host,
    scope: entry.scope,
    key: entry.key,
  };
  const detailAtom = issueEnvironment.detail({ environmentId, input });
  // A listing that moved on must not be answered from a shared copy of the older issue.
  issueEnvironment.oweDetailRefresh(appAtomRegistry, detailAtom);
  const detail = await executeAtomQuery(appAtomRegistry, detailAtom, {
    refresh: true,
    reportFailure: false,
    signal,
  });
  if (detail._tag !== "Success" || detail.value.commentsUnavailable === true) return "error";
  let latest = latestComment(detail.value.comments);
  let cursor = detail.value.commentsCursor;
  for (let page = 0; latest === null && cursor !== null && page < JIRA_COMMENT_PAGE_LIMIT; page++) {
    const older = await runAtomCommand(
      appAtomRegistry,
      issueEnvironment.comments,
      { environmentId, input: { ...input, cursor } },
      { reportFailure: false, signal },
    );
    if (older._tag !== "Success") return "error";
    latest = latestComment(older.value.comments);
    cursor = older.value.nextCursor;
  }
  return latest === null && cursor !== null ? "error" : latest;
}

async function readRow(session: Session, row: JiraFeedRow) {
  session.inflight.add(row.key);
  setRead(row.key, { status: "loading" });
  let result: JiraCommentRead;
  try {
    const latest = await readLatest(session, row.entry);
    result = latest === "error" ? { status: "error" } : { status: "done", latest };
  } catch {
    result = { status: "error" };
  } finally {
    session.inflight.delete(row.key);
  }
  if (session.controller.signal.aborted) return;
  setRead(row.key, session.rows.some((shown) => shown.key === row.key) ? result : undefined);
  pump();
}

/** Starts reads for unread rows of the environment on screen, never more than the concurrency cap. */
function pump() {
  if (current === null) return;
  const session = current;
  const picked = nextToRead(
    session.rows,
    useJiraFeedStore.getState().reads,
    session.inflight,
    JIRA_DETAIL_CONCURRENCY - session.inflight.size,
  );
  for (const row of picked) void readRow(session, row);
}

/** Stops reading: in-flight requests are aborted and their unfinished reads forgotten. */
export function closeJiraFeed() {
  if (current === null) return;
  current.controller.abort();
  current = null;
  useJiraFeedStore.setState((state) => {
    const kept = Object.entries(state.reads).filter(([, read]) => read.status !== "loading");
    return kept.length === Object.keys(state.reads).length
      ? state
      : { reads: Object.fromEntries(kept) };
  });
}

/**
 * Points the reader at the rows now shown. Safe to call on every render: the same environment
 * keeps its session, so only a switch of environment aborts anything.
 */
export function setJiraFeedRows(environmentId: EnvironmentId, rows: ReadonlyArray<JiraFeedRow>) {
  if (current?.environmentId !== environmentId) {
    closeJiraFeed();
    current = { environmentId, rows, controller: new AbortController(), inflight: new Set() };
  } else {
    current.rows = rows;
  }
  const session = current;
  const live = new Set(rows.map((row) => row.key));
  useJiraFeedStore.setState((state) => {
    const kept = Object.entries(state.reads).filter(
      ([key]) => live.has(key) || session.inflight.has(key),
    );
    return kept.length === Object.keys(state.reads).length
      ? state
      : { reads: Object.fromEntries(kept) };
  });
  pump();
}

export function refreshJiraReads(rows: ReadonlyArray<JiraFeedRow>) {
  const inflight = current?.inflight;
  useJiraFeedStore.setState((state) => {
    const reads = { ...state.reads };
    for (const row of rows) {
      if (!inflight?.has(row.key)) delete reads[row.key];
    }
    return { reads };
  });
  pump();
}

export function retryJiraRead(row: JiraFeedRow) {
  setRead(row.key, undefined);
  pump();
}
