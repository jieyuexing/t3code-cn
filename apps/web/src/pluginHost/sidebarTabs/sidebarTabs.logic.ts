import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
  type ProjectId,
} from "@t3tools/contracts";

import {
  getServerAutoTagTitleRules,
  threadHasEffectiveTag,
  type ServerAutoTagTitleRule,
  type ThreadTagPullRequestLike,
  type ThreadTagSource,
} from "./threadTags.logic";

export type SidebarTab = "all" | "etech";

export const SIDEBAR_TABS: ReadonlyArray<SidebarTab> = ["all", "etech"];

export const SIDEBAR_EXCLUDED_TAGS_KEY = "t3code:sidebar:excluded-tags";

export const SIDEBAR_TAB_LABELS: Readonly<Record<SidebarTab, string>> = {
  all: "全部",
  etech: "ETECH",
};

export interface SidebarThreadMatchable extends ThreadTagSource {
  readonly title: string;
  readonly projectId?: ProjectId | string | null | undefined;
}

/** Whether a sidebar thread belongs to ETECH / company work based on its effective ETECH tag. */
export function isEtechSidebarThread(
  thread: SidebarThreadMatchable,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = getServerAutoTagTitleRules(),
): boolean {
  return threadHasEffectiveTag(thread, "ETECH", projectTitle, serverRules);
}

export interface EtechCountThreadLike extends Omit<ThreadSnoozeShell, "source"> {
  readonly title: string;
  readonly projectId?: ProjectId | string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly pullRequests?: ReadonlyArray<ThreadTagPullRequestLike> | undefined;
  readonly source?:
    | (NonNullable<ThreadSnoozeShell["source"]> & {
        readonly tags?: ReadonlyArray<string> | undefined;
        readonly pullRequests?: ReadonlyArray<ThreadTagPullRequestLike> | undefined;
      })
    | {
        readonly tags?: ReadonlyArray<string> | undefined;
        readonly pullRequests?: ReadonlyArray<ThreadTagPullRequestLike> | undefined;
      }
    | undefined;
  readonly archivedAt: string | null;
  readonly deletedAt?: string | null | undefined;
  readonly settledOverride?: string | null | undefined;
  readonly lineage?: OrchestrationV2AppThreadLineage | undefined;
}

/** Counts active (unarchived, non-deleted, top-level, unsettled, unsnoozed) ETECH threads for the tab badge. */
export function countActiveEtechThreads<T extends EtechCountThreadLike>(
  threads: ReadonlyArray<T>,
  projectTitleOf: (thread: T) => string | null | undefined,
  now: string = new Date().toISOString(),
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = getServerAutoTagTitleRules(),
): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt != null) continue;
    if (thread.lineage !== undefined && !isListedThreadLineage(thread.lineage)) continue;
    if (thread.settledOverride === "settled") continue;
    if (effectiveSnoozed(thread as ThreadSnoozeShell, { now })) continue;
    if (isEtechSidebarThread(thread, projectTitleOf(thread), serverRules)) count += 1;
  }
  return count;
}
