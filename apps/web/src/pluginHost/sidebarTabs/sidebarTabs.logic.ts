import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2AppThreadLineage,
  type ProjectId,
} from "@t3tools/contracts";

import {
  threadHasEffectiveTag,
  type ThreadTagPullRequestLike,
  type ThreadTagSource,
} from "./threadTags.logic";

export type SidebarTab = "all" | "etech" | "gtd";

export const SIDEBAR_TABS: ReadonlyArray<SidebarTab> = ["all", "etech", "gtd"];

export const SIDEBAR_EXCLUDED_TAGS_KEY = "t3code:sidebar:excluded-tags";

export const SIDEBAR_TAB_LABELS: Readonly<Record<SidebarTab, string>> = {
  all: "全部",
  etech: "ETECH",
  gtd: "GTD",
};

export interface SidebarThreadMatchable extends ThreadTagSource {
  readonly title: string;
  readonly projectId?: ProjectId | string | null | undefined;
}

/** Whether a sidebar thread belongs to ETECH / company work based on its effective ETECH tag. */
export function isEtechSidebarThread(
  thread: SidebarThreadMatchable,
  projectTitle?: string | null,
): boolean {
  return threadHasEffectiveTag(thread, "ETECH", projectTitle);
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
): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt != null) continue;
    if (thread.lineage !== undefined && !isListedThreadLineage(thread.lineage)) continue;
    if (thread.settledOverride === "settled") continue;
    if (effectiveSnoozed(thread as ThreadSnoozeShell, { now })) continue;
    if (isEtechSidebarThread(thread, projectTitleOf(thread))) count += 1;
  }
  return count;
}

export interface SidebarGtdProjectLike {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string | null | undefined;
}

/** Picks the environment's universe root project cwd for GTD, falling back to the first project with a root. */
export function resolveSidebarGtdCwd(
  projects: ReadonlyArray<SidebarGtdProjectLike>,
  environmentId: EnvironmentId | null,
): string | null {
  if (environmentId === null) return null;
  const scoped = projects.filter(
    (project) =>
      project.environmentId === environmentId &&
      typeof project.workspaceRoot === "string" &&
      project.workspaceRoot.length > 0,
  );
  const exactUniverse = scoped.find((project) => {
    const normalized = project.workspaceRoot!.replace(/[\\/]+$/, "");
    return (
      normalized.endsWith("/jieyuexing-universe") || normalized.endsWith("\\jieyuexing-universe")
    );
  });
  if (exactUniverse) return exactUniverse.workspaceRoot!;
  const containingUniverse = scoped.find((project) =>
    project.workspaceRoot!.includes("jieyuexing-universe"),
  );
  if (containingUniverse) return containingUniverse.workspaceRoot!;
  return scoped[0]?.workspaceRoot ?? null;
}
