/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
} from "@t3tools/contracts/orchestrationV2";
import { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  getServerAutoTagTitleRules,
  normalizeUserTagInput,
  resolveIsolatedWorkTag,
  threadHasEffectiveTag,
  type ServerAutoTagTitleRule,
  type ThreadTagPullRequestLike,
  type ThreadTagSource,
} from "./threadTags.logic";

export type SidebarViewKey = "all" | `tag:${string}`;

export interface SidebarTabItem {
  readonly id: SidebarViewKey;
  readonly label: string;
}

export interface SidebarViewState {
  readonly activeView: SidebarViewKey;
  readonly lastByView: Readonly<Partial<Record<SidebarViewKey, ScopedThreadRef>>>;
}

export const SIDEBAR_EXCLUDED_TAGS_KEY = "t3code:sidebar:excluded-tags";
export const SIDEBAR_TAG_TABS_KEY = "t3code:sidebar:tag-tabs:v1";
export const SIDEBAR_VIEW_STATE_KEY = "t3code:sidebar:view-state:v1";
const decodeThreadRef = Schema.decodeUnknownOption(ScopedThreadRef);

export function sidebarTagViewKey(tag: string): `tag:${string}` {
  return `tag:${tag.trim().toLowerCase()}`;
}

export function normalizePinnedTags(tags: ReadonlyArray<unknown>): ReadonlyArray<string> {
  const pinned = new Map<SidebarViewKey, string>();
  for (const value of tags) {
    if (typeof value !== "string") continue;
    const tag = normalizeUserTagInput(value);
    if (!tag.ok) continue;
    const key = sidebarTagViewKey(tag.value);
    if (!pinned.has(key)) pinned.set(key, tag.value);
  }
  return [...pinned.values()];
}

export function getSidebarTabs(pinnedTags: ReadonlyArray<string>): ReadonlyArray<SidebarTabItem> {
  return [
    { id: "all", label: "全部" },
    ...pinnedTags.map((tag) => ({ id: sidebarTagViewKey(tag), label: tag })),
  ];
}

export function movePinnedTag(
  pinnedTags: ReadonlyArray<string>,
  tag: string,
  direction: -1 | 1,
): ReadonlyArray<string> {
  const from = pinnedTags.findIndex(
    (candidate) => sidebarTagViewKey(candidate) === sidebarTagViewKey(tag),
  );
  const to = from + direction;
  if (from < 0 || to < 0 || to >= pinnedTags.length) return pinnedTags;
  const next = [...pinnedTags];
  [next[from], next[to]] = [pinnedTags[to]!, pinnedTags[from]!];
  return next;
}

function readViewKey(value: unknown): SidebarViewKey | null {
  if (value === "all") return "all";
  if (typeof value !== "string" || !value.startsWith("tag:")) return null;
  const tag = normalizeUserTagInput(value.slice(4));
  return tag.ok ? sidebarTagViewKey(tag.value) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function decodeSidebarViewState(serialized: string | null): SidebarViewState {
  const lastByView: Partial<Record<SidebarViewKey, ScopedThreadRef>> = {};
  if (serialized === null) return { activeView: "all", lastByView };
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    return { activeView: "all", lastByView };
  }
  if (!isRecord(value)) return { activeView: "all", lastByView };
  if (isRecord(value.lastByView)) {
    for (const [rawKey, rawRef] of Object.entries(value.lastByView)) {
      const key = readViewKey(rawKey);
      const ref = Option.getOrNull(decodeThreadRef(rawRef));
      if (key !== null && ref !== null) lastByView[key] = ref;
    }
  }
  return { activeView: readViewKey(value.activeView) ?? "all", lastByView };
}

export function findSidebarViewThread<
  T extends {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly archivedAt: string | null;
    readonly deletedAt: string | null;
  },
>(threads: ReadonlyArray<T>, ref: ScopedThreadRef | null | undefined): T | null {
  if (!ref) return null;
  return (
    threads.find(
      (thread) =>
        thread.environmentId === ref.environmentId &&
        thread.id === ref.threadId &&
        thread.archivedAt === null &&
        thread.deletedAt === null,
    ) ?? null
  );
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
