import { part, plural, type M, msg } from "gt-react";
import type { IssueComment, IssueListEntry, IssueListResult } from "@t3tools/contracts/issue";

export const JIRA_FEED_ID = "jira";
export const JIRA_DETAIL_CONCURRENCY = 3;
export const JIRA_COMMENT_PAGE_LIMIT = 3;
const JIRA_SNIPPET_LENGTH = 90;

export interface JiraLatestComment {
  readonly author: string | null;
  readonly createdAt: string;
  readonly snippet: string;
}

/** One entry's comment read: `latest: null` means the issue really has no comment. */
export type JiraCommentRead =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "done"; readonly latest: JiraLatestComment | null };

/** A changed `updatedAt` makes the old read stale, so the key carries it. */
export function jiraReadKey(environmentId: string, entryKey: string, updatedAt: string): string {
  return `${environmentId}\u0000${entryKey}\u0000${updatedAt}`;
}

export function commentSnippet(body: string): string {
  const plain = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*~]{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(plain);
  return chars.length > JIRA_SNIPPET_LENGTH
    ? `${chars.slice(0, JIRA_SNIPPET_LENGTH).join("")}…`
    : plain;
}

export function latestComment(comments: ReadonlyArray<IssueComment>): JiraLatestComment | null {
  let newest: IssueComment | null = null;
  for (const comment of comments) {
    if (
      newest === null ||
      !Number.isFinite(Date.parse(newest.createdAt)) ||
      Date.parse(comment.createdAt) > Date.parse(newest.createdAt)
    ) {
      newest = comment;
    }
  }
  if (newest === null) return null;
  return {
    author: newest.author?.name?.trim() || newest.author?.login || null,
    createdAt: newest.createdAt,
    snippet: commentSnippet(newest.body),
  };
}

export function formatCommentAge(createdAt: string, now: number, resolve: M): string {
  const time = Date.parse(createdAt);
  if (!Number.isFinite(time)) return "";
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return resolve(msg("Just now"));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return resolve(
      msg`${plural({ count: minutes }, { one: part`${{ count: minutes }} minute ago`, other: part`${{ count: minutes }} minutes ago` })}`,
    );
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return resolve(
      msg`${plural({ count: hours }, { one: part`${{ count: hours }} hour ago`, other: part`${{ count: hours }} hours ago` })}`,
    );
  const days = Math.floor(hours / 24);
  if (days < 30)
    return resolve(
      msg`${plural({ count: days }, { one: part`${{ count: days }} day ago`, other: part`${{ count: days }} days ago` })}`,
    );
  const months = Math.floor(days / 30);
  if (days < 365)
    return resolve(
      msg`${plural({ count: months }, { one: part`${{ count: months }} month ago`, other: part`${{ count: months }} months ago` })}`,
    );
  return resolve(
    msg`${plural({ count: Math.floor(days / 365) }, { one: part`${{ count: Math.floor(days / 365) }} year ago`, other: part`${{ count: Math.floor(days / 365) }} years ago` })}`,
  );
}

/** Entries not yet read and not being read, in list order, up to the free worker slots. */
export function nextToRead<T extends { readonly key: string }>(
  rows: ReadonlyArray<T>,
  reads: Readonly<Record<string, JiraCommentRead>>,
  inflight: ReadonlySet<string>,
  slots: number,
): ReadonlyArray<T> {
  if (slots <= 0) return [];
  const picked: T[] = [];
  for (const row of rows) {
    if (reads[row.key] !== undefined || inflight.has(row.key)) continue;
    picked.push(row);
    if (picked.length >= slots) break;
  }
  return picked;
}

export function jiraEntries(entries: ReadonlyArray<IssueListEntry>): ReadonlyArray<IssueListEntry> {
  return entries.filter((entry) => entry.tracker === "jira");
}

export interface JiraListProblem {
  readonly kind: "failed" | "unconfigured" | "absent";
  readonly messages: ReadonlyArray<string>;
}

export interface JiraListReport {
  /** Set only when there is no ticket to show and the reason is not "none assigned". */
  readonly problem: JiraListProblem | null;
  /** Jira projects that failed while others answered. */
  readonly failures: ReadonlyArray<string>;
}

const unique = (messages: ReadonlyArray<string>) => [...new Set(messages)];

/**
 * A listing answers with success even when Jira could not be read: the cause sits in `errors`
 * (per project) and `trackers` (per host), so "no tickets" is claimed only when neither names Jira.
 */
export function jiraListReport(result: IssueListResult): JiraListReport {
  const jiraProjects =
    result.scopes === undefined
      ? null
      : new Set(result.scopes.filter((scope) => scope.tracker === "jira").map((s) => s.projectId));
  const errors = result.errors.filter(
    (error) => jiraProjects === null || jiraProjects.has(error.projectId),
  );
  const messages = unique(errors.map((error) => error.message));
  if (jiraEntries(result.entries).length > 0) {
    return { problem: null, failures: messages };
  }
  if (errors.length > 0) return { problem: { kind: "failed", messages }, failures: [] };
  const trackers = result.trackers.filter((tracker) => tracker.tracker === "jira");
  if (trackers.length === 0) return { problem: { kind: "absent", messages: [] }, failures: [] };
  if (trackers.every((tracker) => !tracker.configured)) {
    return {
      problem: {
        kind: "unconfigured",
        messages: unique(trackers.flatMap((tracker) => (tracker.detail ? [tracker.detail] : []))),
      },
      failures: [],
    };
  }
  return { problem: null, failures: [] };
}
