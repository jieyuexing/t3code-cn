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

import { getUserThreadTags, isEtechTag } from "./threadTags.logic";

export type SidebarTab = "all" | "etech" | "gtd";

export const SIDEBAR_TABS: ReadonlyArray<SidebarTab> = ["all", "etech", "gtd"];

export const SIDEBAR_TAB_LABELS: Readonly<Record<SidebarTab, string>> = {
  all: "全部",
  etech: "ETECH",
  gtd: "GTD",
};

const ETECH_CLUE_PATTERN =
  /(?<![a-z0-9])(?:gwh|nsnet|etech|telin|tet|tei|gofcat|glgs|osn|work|redmine|sharepoint|costman|weblogic|eclipse)(?![a-z0-9])|(?<![a-z0-9])sir#/i;

export interface SidebarThreadMatchable {
  readonly title: string;
  readonly projectId?: ProjectId | string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly source?: { readonly tags?: ReadonlyArray<string> | undefined } | undefined;
}

/** Whether a sidebar thread belongs to ETECH / company work based on its tags, title or project title. */
export function isEtechSidebarThread(
  thread: SidebarThreadMatchable,
  projectTitle?: string | null,
): boolean {
  if (getUserThreadTags(thread).some(isEtechTag)) return true;
  const candidates = [thread.title, projectTitle];
  return candidates.some(
    (value) => typeof value === "string" && value !== "" && ETECH_CLUE_PATTERN.test(value),
  );
}

export interface EtechCountThreadLike extends Omit<ThreadSnoozeShell, "source"> {
  readonly title: string;
  readonly projectId?: ProjectId | string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly source?:
    | (NonNullable<ThreadSnoozeShell["source"]> & {
        readonly tags?: ReadonlyArray<string> | undefined;
      })
    | { readonly tags?: ReadonlyArray<string> | undefined }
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
