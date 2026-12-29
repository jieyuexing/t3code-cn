import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { useWebAppStore } from "~/cn/rail/webAppStore.cn";
import { jiraHostsOf } from "~/cn/rail/webApps.logic.cn";

import { useIssueList, type IssueListTarget } from "~/state/issues";

import { jiraEntries, jiraListReport, jiraReadKey } from "./jiraFeed.logic";
import {
  closeJiraFeed,
  refreshJiraReads,
  setJiraFeedRows,
  type JiraFeedRow,
} from "./jiraFeedStore";

const ASSIGNED_LIMIT = 50;

/** The signed-in account's open Jira issues in one environment, newest activity first. */
export function useJiraAssigned(environmentId: EnvironmentId) {
  const targets: ReadonlyArray<IssueListTarget> = [
    {
      environmentId,
      input: { state: "open", involvement: "assigned", limit: ASSIGNED_LIMIT, sort: "updated" },
    },
  ];
  const list = useIssueList(targets);
  const result = list.answers.find(([id]) => id === environmentId)?.[1] ?? null;
  const rows: ReadonlyArray<JiraFeedRow> = jiraEntries(result?.entries ?? []).map((entry) => {
    const id = issueEntryKey(entry);
    return { id, key: jiraReadKey(environmentId, id, entry.updatedAt), entry };
  });
  const report = result === null ? null : jiraListReport(result);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the comment reader is an external worker that must follow the rows on screen; it keeps its session when rows are rebuilt
  useEffect(() => {
    setJiraFeedRows(environmentId, rows);
  }, [environmentId, rows]);

  // The rail needs these to know whether the Jira app's tab still shows Jira.
  const hosts = jiraHostsOf(rows.map((row) => row.entry)).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the hosts across reloads for the rail, which does not read the list itself
  useEffect(() => {
    if (hosts !== "") useWebAppStore.getState().rememberJiraHosts(environmentId, hosts.split("\n"));
  }, [environmentId, hosts]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closing the panel aborts the reader's in-flight requests
  useEffect(() => closeJiraFeed, []);

  return {
    rows,
    loaded: result !== null,
    problem: report?.problem ?? null,
    failures: report?.failures ?? [],
    isPending: list.isPending,
    error: list.error,
    retry: list.retry,
    refresh: () => {
      list.refresh();
      refreshJiraReads(rows);
    },
  };
}
