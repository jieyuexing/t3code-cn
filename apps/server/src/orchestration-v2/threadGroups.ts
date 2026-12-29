// oxlint-disable effecttsgo/node-builtin-import -- newGroupFor is a pure synchronous helper that mints the group id with randomUUID
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as NodeCrypto from "node:crypto";

import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
  type ThreadGroup,
} from "@t3tools/contracts/orchestrationV2";

const NAME_MAX_LENGTH = 80;

/** A thread title as a group name: one line, within the length limit, never empty. */
const groupName = (title: string) =>
  graphemePrefix(title.replace(/[\p{Cc}\s]+/gu, " ").trim(), NAME_MAX_LENGTH).trim() ||
  "Thread group";

/** False for a thread that thread lists show under another thread or run, so it shares no group. */
export const canShareGroup = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "delegatedFrom" | "workflowRun">,
) =>
  isListedThreadLineage(thread.lineage) &&
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

/**
 * A new group for an ungrouped thread and the thread it just launched or forked, named after it.
 * Undefined unless the thread can share a group. The id is new each time, so a thread the user
 * took out of a group never rejoins the threads it left there.
 */
export const newGroupFor = (
  thread: Pick<OrchestrationV2ThreadShell, "title" | "lineage" | "delegatedFrom" | "workflowRun">,
): ThreadGroup | undefined =>
  canShareGroup(thread)
    ? { id: NodeCrypto.randomUUID(), name: groupName(thread.title) }
    : undefined;

type GroupEntry = NonNullable<ThreadGroup["parents"]>[number];

/** fork: Whether `group` has a place that a machine without subgroups would lose. */
export const isNestedGroup = (group: ThreadGroup) =>
  group.parents !== undefined || group.placedAt !== undefined;

/** fork: Whether `group` is this group or nested in it. */
export const inThreadGroup = (group: ThreadGroup, groupId: string) =>
  group.id === groupId || (group.parents ?? []).some((parent) => parent.id === groupId);

/**
 * fork: Whether a thread already holds a later, different parent for one of `parents`, the outer
 * chain a write asks for. The writer read that group before it moved.
 */
export const parentMovedSince = (
  parents: ReadonlyArray<GroupEntry>,
  held: ReadonlyArray<ThreadGroup>,
) =>
  held.some((group) => {
    const path = [...(group.parents ?? []), group];
    return path.some((entry, depth) => {
      const at = parents.findIndex((sent) => sent.id === entry.id);
      return (
        at >= 0 &&
        (entry.placedAt ?? 0) > (parents[at]!.placedAt ?? 0) &&
        path[depth - 1]?.id !== parents[at - 1]?.id
      );
    });
  });

/**
 * fork: The group a `thread.group.set` stores. A client that predates nesting writes neither
 * `parents` nor `placedAt`, so the thread's own group keeps its place.
 */
export const storedThreadGroup = (
  next: ThreadGroup | null,
  current: ThreadGroup | null | undefined,
): ThreadGroup | null => {
  if (next === null) return null;
  const legacy = next.parents === undefined && next.placedAt === undefined;
  const { parents, placedAt } = legacy && next.id === current?.id ? current : next;
  const { parents: _, placedAt: __, ...group } = next;
  return {
    ...group,
    ...(parents?.length ? { parents } : {}),
    ...(placedAt === undefined ? {} : { placedAt }),
  };
};

export const canBeGroupMember = (
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "lineage"
    | "delegatedFrom"
    | "workflowRun"
    | "archivedAt"
    | "deletedAt"
    | "handoff"
    | "creationSource"
  >,
) =>
  thread.archivedAt === null &&
  thread.deletedAt === null &&
  (thread.handoff == null || thread.handoff.state === "failed") &&
  canShareGroup(thread) &&
  !isProviderNativeSubagentThread(thread);

export const groupMemberMatches = (
  group: ThreadGroup | null | undefined,
  groupId: string,
  includeSubgroups: boolean,
  held: readonly ThreadGroup[],
) =>
  group?.id === groupId ||
  (group != null &&
    includeSubgroups &&
    inThreadGroup(group, groupId) &&
    !parentMovedSince([...(group.parents ?? []), group], held));

export const groupMemberProcessed = (thread: Pick<OrchestrationV2ThreadShell, "settledOverride">) =>
  thread.settledOverride === "settled";

export const groupMemberBusy = (thread: OrchestrationV2ThreadShell) =>
  thread.hasActionableProposedPlan ||
  thread.handoffBlocked === true ||
  (thread.runningSubagentCount ?? 0) > 0 ||
  thread.activeRunId !== null ||
  ["queued", "preparing", "starting", "running", "waiting"].includes(thread.status) ||
  thread.pendingRuntimeRequest !== null ||
  (thread.pendingBackgroundTasks?.length ?? 0) > 0;
