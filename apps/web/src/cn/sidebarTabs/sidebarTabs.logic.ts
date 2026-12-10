/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
  type ProjectId,
} from "@t3tools/contracts";

/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  getServerAutoTagTitleRules,
  resolveIsolatedWorkTag,
  threadHasEffectiveTag,
  type ServerAutoTagTitleRule,
  type ThreadTagPullRequestLike,
  type ThreadTagSource,
} from "./threadTags.logic";

export type SidebarTab = "all" | "isolatedWork";

export interface SidebarTabItem {
  readonly id: SidebarTab;
  readonly label: string;
}

export const SIDEBAR_EXCLUDED_TAGS_KEY = "t3code:sidebar:excluded-tags";

export function getSidebarTabs(isolatedWorkTag: string | null): ReadonlyArray<SidebarTabItem> {
  return isolatedWorkTag === null
    ? [{ id: "all", label: "全部" }]
    : [
        { id: "all", label: "全部" },
        { id: "isolatedWork", label: isolatedWorkTag },
      ];
}

export interface SidebarThreadMatchable extends ThreadTagSource {
  readonly title: string;
  readonly projectId?: ProjectId | string | null | undefined;
}

/** Whether a sidebar thread belongs to the configured isolated-work bucket based on its effective tag. */
export function isIsolatedWorkSidebarThread(
  thread: SidebarThreadMatchable,
  projectTitle?: string | null,
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = getServerAutoTagTitleRules(),
  isolatedWorkTag: string | null = resolveIsolatedWorkTag(serverRules),
): boolean {
  return (
    isolatedWorkTag !== null &&
    threadHasEffectiveTag(thread, isolatedWorkTag, projectTitle, serverRules)
  );
}

export interface IsolatedWorkCountThreadLike extends Omit<ThreadSnoozeShell, "source"> {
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

/** Counts active (unarchived, non-deleted, top-level, unsettled, unsnoozed) isolated-work threads for the tab badge. */
export function countActiveIsolatedWorkThreads<T extends IsolatedWorkCountThreadLike>(
  threads: ReadonlyArray<T>,
  projectTitleOf: (thread: T) => string | null | undefined,
  now: string = new Date().toISOString(),
  serverRules: ReadonlyArray<ServerAutoTagTitleRule> = getServerAutoTagTitleRules(),
  isolatedWorkTag: string | null = resolveIsolatedWorkTag(serverRules),
): number {
  if (isolatedWorkTag === null) return 0;
  let count = 0;
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt != null) continue;
    if (thread.lineage !== undefined && !isListedThreadLineage(thread.lineage)) continue;
    if (thread.settledOverride === "settled") continue;
    if (effectiveSnoozed(thread as ThreadSnoozeShell, { now })) continue;
    if (isIsolatedWorkSidebarThread(thread, projectTitleOf(thread), serverRules, isolatedWorkTag)) {
      count += 1;
    }
  }
  return count;
}
