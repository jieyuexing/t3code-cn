import { resolveSidebarRowLayout, type SidebarRowLayout } from "../threadRowLayout.ts";
import { CN_SIDEBAR_ROW_ITEM_IDS } from "../threadRowLayout.cn.ts";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { isThreadGroupLead, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ProjectIconColor } from "@t3tools/contracts/project";
import { foldSearchText } from "@t3tools/shared/path";
import { msg, type M } from "gt-i18n";
import {
  legacyThreadPullRequestKey,
  resolveThreadCurrentPullRequestLink,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../threadPullRequests.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { ThreadListSection } from "./threadList.ts";
import {
  adjacentNestedMembers,
  threadGroupAncestors,
  threadGroupPathLabel,
  threadGroupRootIds,
  threadGroupSubtrees,
  threadGroupTree,
  type ThreadGroupTree,
} from "./threadGroupTree.cn.ts";

type Grouped = {
  readonly group?: ThreadGroup | null | undefined;
  readonly groupLeadId?: string | null | undefined;
};

export function threadGroupLeadMenuItem(thread: Grouped & { archivedAt?: string | null }, m: M) {
  if (thread.group == null || thread.archivedAt != null) return undefined;
  const groupLead = !isThreadGroupLead(thread);
  return {
    id: groupLead ? "group:lead" : "group:release-lead",
    title: groupLead ? m(msg("Set as group lead")) : m(msg("Clear group lead")),
    image: "flag" as const,
  };
}

export function threadGroupIcons(threads: readonly Listed[]) {
  const icons = new Map<string, NonNullable<ThreadGroup["icon"]>>();
  for (const { group, archivedAt } of threads) {
    if (archivedAt === null && group?.icon && !icons.has(group.id)) icons.set(group.id, group.icon);
  }
  return icons;
}

export function threadGroups<T extends Grouped>(threads: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    if (!thread.group) continue;
    const members = groups.get(thread.group.id);
    if (members) members.push(thread);
    else groups.set(thread.group.id, [thread]);
  }
  return groups;
}

const groupLeadFirst = (left: Grouped, right: Grouped) =>
  Number(isThreadGroupLead(right)) - Number(isThreadGroupLead(left));

/** 手机平铺每个组，组主所在的组块先于它的子组。 */
export function flatGroupLeadOrder<T extends Grouped>(
  threads: readonly T[],
  tree: ThreadGroupTree,
): readonly T[] {
  const leadingGroups = new Set<string>();
  for (const thread of threads) {
    if (thread.group && isThreadGroupLead(thread)) leadingGroups.add(thread.group.id);
  }
  if (leadingGroups.size === 0) return threads;
  const grouped = threadGroups(threads);
  const result: T[] = [];
  const appendGroup = (id: string) => {
    const rows = grouped.get(id);
    if (rows === undefined) return;
    result.push(...rows.sort(groupLeadFirst));
    grouped.delete(id);
  };
  for (const thread of threads) {
    if (thread.group == null) {
      result.push(thread);
      continue;
    }
    for (const { id } of tree.get(thread.group.id)?.parents ?? []) {
      if (leadingGroups.has(id)) appendGroup(id);
    }
    appendGroup(thread.group.id);
  }
  return result;
}

// Each block takes its highest member's position in the shelf order. With `groupsFirst`, the
// blocks keep that order but list before every ungrouped thread. Pinned keeps the order of its
// pins, and Settled the order it pages in, so neither asks for it.
export function adjacentGroupMembers<T extends Grouped>(
  threads: readonly T[],
  groupsFirst = false,
  // fork: 嵌套分组。只有画层级的列表传树；平铺标题的列表要让每个叶子组保持相邻。
  tree?: ThreadGroupTree,
): readonly T[] {
  if (tree && threads.some((thread) => thread.group && tree.get(thread.group.id)?.parents))
    return adjacentNestedMembers(threads, groupsFirst, tree);
  const groups = threadGroups(threads);
  if (groups.size === 0) return threads;
  for (const members of groups.values()) {
    members.sort(groupLeadFirst);
  }
  if (groupsFirst)
    return [...groups.values()].flat().concat(threads.filter((thread) => !thread.group));
  const result: T[] = [];
  for (const thread of threads) {
    if (!thread.group) result.push(thread);
    else {
      const members = groups.get(thread.group.id);
      if (members) result.push(...members);
      groups.delete(thread.group.id);
    }
  }
  return result;
}

// A pinned member keeps the whole group in Pinned. Snoozed and settled members are not passed in:
// those decisions stay per thread.
export function placePinnedGroups<T extends Grouped>(
  pinned: T[],
  active: T[],
  tree?: ThreadGroupTree,
) {
  const rootId = threadGroupRootIds(pinned.concat(active), tree);
  const pinnedGroups = new Set<string>();
  for (const thread of pinned) if (thread.group) pinnedGroups.add(rootId(thread.group));
  if (pinnedGroups.size === 0) return;
  const stay: T[] = [];
  for (const thread of active.splice(0)) {
    (thread.group && pinnedGroups.has(rootId(thread.group)) ? pinned : stay).push(thread);
  }
  active.push(...stay);
}

type Pinnable = Grouped & {
  readonly archivedAt: string | null;
  readonly pinnedAt?: string | null | undefined;
};

const NO_PIN_TARGETS: readonly never[] = [];

/** Pinning promotes snoozed and settled threads, so those group headings do not offer it. */
export function threadGroupPinnable(section: ThreadListSection) {
  return section !== "snoozed" && section !== "settled";
}

/** Every unarchived pinned thread, by group and by the groups it is nested in. */
export function pinnedThreadsByGroup<T extends Pinnable>(threads: readonly T[]) {
  return threadGroupSubtrees(
    threads.filter((thread) => thread.archivedAt === null && thread.pinnedAt != null),
    threadGroupTree(threads),
  );
}

/** Every unarchived pinned thread, by its own group only. */
export function directPinnedThreadsByGroup<T extends Pinnable>(threads: readonly T[]) {
  return threadGroups(
    threads.filter((thread) => thread.archivedAt === null && thread.pinnedAt != null),
  );
}

/**
 * What a group heading's Pin group acts on: the threads under it. Under Pinned it unpins, and also
 * reaches pinned members the list hides (other projects, snoozed, settled), since any of them would
 * bring the group back to Pinned.
 */
export function threadGroupPinTargets<T extends Pinnable>(
  heading: { readonly section: ThreadListSection; readonly groupId: string },
  members: readonly T[],
  pinnedByGroup: ReadonlyMap<string, readonly T[]>,
): readonly T[] {
  return heading.section === "pinned"
    ? (pinnedByGroup.get(heading.groupId) ?? NO_PIN_TARGETS)
    : members;
}

type GroupMember = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "projectId"
  | "modelSelection"
  | "pullRequests"
  | "linkedPullRequest"
  | "branchPullRequest"
>;

function pullRequestIdentity(thread: GroupMember) {
  // Every shown link counts: a row with a second pull request shows a badge its sibling does not.
  if (thread.pullRequests && resolveThreadCurrentPullRequestLink(thread.pullRequests)) {
    return visibleThreadPullRequests(thread.pullRequests)
      .map(threadPullRequestKeyOf)
      .sort()
      .join("\n");
  }
  const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
  return legacy ? threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)) : null;
}

/** The traits that differ between the members of a group. Mobile rows show only these. */
export interface GroupDifferences {
  readonly environment: boolean;
  readonly model: boolean;
  readonly pullRequest: boolean;
  readonly project: boolean;
  /** Two or more traits differ, so they take a line under the title. */
  readonly multiline: boolean;
  readonly layout: SidebarRowLayout;
}

const DIFFERENCES_WITH_SUBAGENTS = new WeakMap<GroupDifferences, SidebarRowLayout>();

// One shared object for each combination, so a row re-renders only when its traits change.
const DIFFERENCES: readonly GroupDifferences[] = Array.from({ length: 16 }, (_, mask) => {
  const [environment, model, pullRequest, project] = [1, 2, 4, 8].map((bit) => (mask & bit) !== 0);
  const multiline = Number(environment) + Number(model) + Number(pullRequest) > 1;
  const top = [
    ...(project ? ["projectIcon"] : []),
    "title",
    ...(pullRequest ? ["pullRequest"] : []),
  ];
  const layoutFor = (subagents: boolean) => {
    const detail = [
      ...(environment ? ["environment:wide"] : []),
      ...(subagents ? ["subagents"] : []),
      ...(model ? ["agents"] : []),
    ];
    // An item takes its first place, so a trait placed above is not hidden.
    return resolveSidebarRowLayout({
      top: multiline ? top : [...top, ...detail],
      bottom: multiline ? detail : [],
      keep: multiline ? ["bottom"] : [],
      hidden: [
        "projectIcon",
        "projectName",
        "environment",
        "branch",
        "terminals",
        "subagents",
        "pullRequest",
        "issues",
        "agents",
        "time",
        ...CN_SIDEBAR_ROW_ITEM_IDS,
      ],
    });
  };
  const differences: GroupDifferences = {
    environment: environment!,
    model: model!,
    pullRequest: pullRequest!,
    project: project!,
    multiline,
    layout: layoutFor(false),
  };
  DIFFERENCES_WITH_SUBAGENTS.set(differences, layoutFor(true));
  return differences;
});

export function threadGroupRowLayout(
  differences: GroupDifferences,
  rowLayout: SidebarRowLayout,
): SidebarRowLayout {
  return rowLayout.hidden.some((token) => token.id === "subagents")
    ? differences.layout
    : (DIFFERENCES_WITH_SUBAGENTS.get(differences) ?? differences.layout);
}

function groupDifferences<T extends GroupMember>(
  members: readonly T[],
  projectKey: (thread: T) => string,
): GroupDifferences {
  const first = members[0]!;
  const pullRequest = pullRequestIdentity(first);
  const differs = (same: (thread: T) => boolean) => members.some((thread) => !same(thread));
  return DIFFERENCES[
    (differs((t) => t.environmentId === first.environmentId) ? 1 : 0) |
      (differs(
        (t) =>
          t.modelSelection.model === first.modelSelection.model &&
          t.modelSelection.instanceId === first.modelSelection.instanceId,
      )
        ? 2
        : 0) |
      (differs((t) => pullRequestIdentity(t) === pullRequest) ? 4 : 0) |
      (differs((t) => projectKey(t) === projectKey(first)) ? 8 : 0)
  ]!;
}

export interface ThreadGroupRow {
  /** The group name and member count, on the first row of the group only. */
  readonly heading: string | null;
  readonly differences: GroupDifferences;
  readonly color: ProjectIconColor | undefined;
}

export function groupRowsEqual(a: ThreadGroupRow | undefined, b: ThreadGroupRow | undefined) {
  return (
    a === b ||
    (a?.heading === b?.heading && a?.differences === b?.differences && a?.color === b?.color)
  );
}

// Native virtual lists render a heading with the first row so that shelf offsets
// and swipe targets still refer to individual threads. `loaded` is every loaded thread of the
// shelf when `threads` is one page of it: a group with members below the page counts as "3+".
export function threadGroupRows(
  threads: readonly EnvironmentThreadShell[],
  icons: ReturnType<typeof threadGroupIcons>,
  loaded: readonly EnvironmentThreadShell[] = threads,
  tree = threadGroupTree(loaded),
) {
  const rows = new Map<EnvironmentThreadShell, ThreadGroupRow>();
  const loadedGroups = loaded === threads ? null : threadGroups(loaded);
  for (const [id, members] of threadGroups(threads)) {
    const icon = icons.get(id);
    const differences = groupDifferences(members, (t) => `${t.environmentId}:${t.projectId}`);
    const more = (loadedGroups?.get(id)?.length ?? 0) > members.length ? "+" : "";
    for (const thread of members) {
      rows.set(thread, {
        heading:
          thread === members[0]
            ? `${threadGroupPathLabel(tree.get(id)!)}  ·  ${members.length}${more}`
            : null,
        differences,
        color: icon && icon.kind !== "emoji" ? icon.color : undefined,
      });
    }
  }
  return rows;
}

export function threadGroupPullRequestCount(members: readonly GroupMember[]) {
  // A fork keeps its source's pull requests, so count each one once.
  const keys = new Set<string>();
  for (const thread of members) {
    const visible = visibleThreadPullRequests(thread.pullRequests);
    for (const link of visible) keys.add(threadPullRequestKeyOf(link));
    const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
    if (visible.length === 0 && legacy) {
      keys.add(threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)));
    }
  }
  return keys.size;
}

// Snoozed and Settled hold threads set aside, so their groups start collapsed.
const threadGroupStartsCollapsed = (section: ThreadListSection) =>
  section === "snoozed" || section === "settled";

// A saved key is a group toggled away from how its section starts. Pinned and Active cannot
// list the same group together, so sharing the bare group id preserves the state across
// pin/unpin. Parked shelves keep section-scoped keys so toggling there never collapses or
// expands the same group above.
function threadGroupCollapseKey(section: ThreadListSection, groupId: string) {
  return threadGroupStartsCollapsed(section) ? `${section}:${groupId}` : groupId;
}

export function threadGroupCollapsed(
  section: ThreadListSection,
  groupId: string,
  toggled: ReadonlySet<string> | undefined,
) {
  return (
    (toggled?.has(threadGroupCollapseKey(section, groupId)) ?? false) !==
    threadGroupStartsCollapsed(section)
  );
}

const MAX_TOGGLED_THREAD_GROUPS = 200;

/** Flips a group's saved toggle. Ids the list does not show stay saved; the cap bounds storage. */
export function toggleThreadGroupCollapse(
  toggled: readonly string[],
  section: ThreadListSection,
  groupId: string,
): string[] {
  const key = threadGroupCollapseKey(section, groupId);
  return toggled.includes(key)
    ? toggled.filter((id) => id !== key)
    : [...toggled, key].slice(-MAX_TOGGLED_THREAD_GROUPS);
}

type Listed = Grouped & {
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
};

/**
 * The groups a thread can join: one per id among the unarchived `threads`, by name. A group
 * whose members have all settled is left out; reopen it to add threads again.
 */
function listedThreadGroups(threads: readonly Listed[]): ThreadGroup[] {
  // A member that joined from an older client may lack the icon or the parents.
  const live = threads.filter((thread) => thread.archivedAt === null);
  const tree = threadGroupTree(live);
  return [...threadGroupSubtrees(live, tree)]
    .filter(([, members]) => members.some((thread) => thread.settledOverride !== "settled"))
    .map(([id]) => tree.get(id)!)
    .sort((a, b) => threadGroupPathLabel(a).localeCompare(threadGroupPathLabel(b)));
}

/**
 * `listedThreadGroups` that returns the previous array while the groups and their names stay
 * the same, so list rows that take it re-render only when a group changes.
 */
export function createListedThreadGroupsCache() {
  let previous: ThreadGroup[] = [];
  let previousKey = "";
  return (threads: readonly Listed[]) => {
    const groups = listedThreadGroups(threads);
    const key = groups
      .map(
        (group) =>
          `${group.id}\u0000${JSON.stringify([group.name, group.icon, group.parents, group.placedAt])}`,
      )
      .join("\n");
    if (key !== previousKey) {
      previous = groups;
      previousKey = key;
    }
    return previous;
  };
}

/** A rename or ungroup covers every member, subgroups and threads a filter hides included. */
export function threadGroupEditTargets<T extends Listed>(
  threads: readonly T[],
  groupId: string,
): T[] {
  const live = threads.filter((thread) => thread.archivedAt === null);
  return threadGroupSubtrees(live).get(groupId) ?? [];
}

/** A typed group name the contract accepts, or null when nothing is left. */
export function threadGroupName(raw: string) {
  const name = raw
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 80)
    .replace(/\p{Surrogate}$/u, "")
    .trim();
  return name.length > 0 ? name : null;
}

/** Groups with their names prepared for `threadGroupSearch`, so typing does not fold them again. */
export function searchableThreadGroups(groups: readonly ThreadGroup[]) {
  return groups.map((group) => {
    const lowercaseName = group.name.toLowerCase();
    const foldedName = foldSearchText(group.name);
    // Null when folding changes nothing, so most names need only one search.
    return { group, lowercaseName, foldedName: foldedName === lowercaseName ? null : foldedName };
  });
}

/** Whether a group's name contains `query`, as typed or without Latin accents, ignoring case. */
export function threadGroupSearch(query: string) {
  const lowercaseQuery = query.toLowerCase();
  const foldedQuery = foldSearchText(query);
  return ({
    lowercaseName,
    foldedName,
  }: ReturnType<typeof searchableThreadGroups>[number]): boolean =>
    foldedName === null
      ? lowercaseName.includes(foldedQuery)
      : // Folding composes か + U+3099 into が, which alone would hide it from か.
        lowercaseName.includes(lowercaseQuery) || foldedName.includes(foldedQuery);
}

export interface ThreadGroupDestination {
  readonly projectRef: ScopedProjectRef;
  readonly projectLabel: string;
  /** The machine's name, when the destinations are on more than one machine. */
  readonly environmentLabel: string | null;
}

/**
 * Where "New thread in group" can start a thread: each project and machine that holds a member
 * of the group, in member order. `projectLabel` returns null where a thread cannot start: the
 * project is gone or archived, or its machine is offline, has Thread groups off, or does not
 * let this client start threads.
 */
export function threadGroupDestinations(input: {
  readonly members: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }>;
  readonly projectLabel: (projectRef: ScopedProjectRef) => string | null;
  readonly environmentLabel: (environmentId: EnvironmentId) => string | null;
}): ThreadGroupDestination[] {
  const seen = new Set<string>();
  const destinations: Array<Omit<ThreadGroupDestination, "environmentLabel">> = [];
  for (const { environmentId, projectId } of input.members) {
    const key = `${environmentId}:${projectId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const projectRef = { environmentId, projectId };
    const projectLabel = input.projectLabel(projectRef);
    if (projectLabel !== null) destinations.push({ projectRef, projectLabel });
  }
  const machines = new Set(destinations.map(({ projectRef }) => projectRef.environmentId));
  return destinations.map((destination) => ({
    ...destination,
    environmentLabel:
      machines.size > 1 ? input.environmentLabel(destination.projectRef.environmentId) : null,
  }));
}

/**
 * The group a new thread joins under the group's current name, icon and place: what the unarchived
 * members say, else any member, else `group` as the draft stored it.
 */
function currentThreadGroup(group: ThreadGroup, threads: readonly Grouped[]): ThreadGroup {
  return (
    threadGroupTree(threads).get(group.id) ??
    threadGroupTree(threads.map((thread) => ({ group: thread.group }))).get(group.id) ??
    group
  );
}

/**
 * fork: The `group` field of a new thread's first send. Empty when its machine would save a
 * subgroup without its parents.
 */
export function firstSendThreadGroup(
  group: ThreadGroup,
  threads: readonly Grouped[],
  nests: boolean,
): { readonly group?: ThreadGroup } {
  const current = currentThreadGroup(group, threads);
  return current.parents?.length && !nests ? {} : { group: current };
}

const NO_DESTINATIONS: readonly ThreadGroupDestination[] = [];

/**
 * `threadGroupDestinations` for every group, by group id. A group whose destinations stay the
 * same keeps its previous array, so a heading that takes it re-renders only when they change.
 */
export function createThreadGroupDestinationsCache() {
  let previous = new Map<string, { key: string; destinations: ThreadGroupDestination[] }>();
  return (input: {
    readonly threads: ReadonlyArray<{
      readonly group?: ThreadGroup | null | undefined;
      readonly archivedAt: string | null;
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
    }>;
    readonly projectLabel: (projectRef: ScopedProjectRef) => string | null;
    readonly environmentLabel: (environmentId: EnvironmentId) => string | null;
    /** fork: Whether a machine can store a subgroup, so a new thread may start in one there. */
    readonly nests: (environmentId: EnvironmentId) => boolean;
  }) => {
    const next = new Map<string, { key: string; destinations: ThreadGroupDestination[] }>();
    const live = input.threads.filter((thread) => thread.archivedAt === null);
    const tree = threadGroupTree(live);
    for (const [groupId, members] of threadGroupSubtrees(live, tree)) {
      const subgroup = tree.get(groupId)!.parents !== undefined;
      const destinations = threadGroupDestinations({
        ...input,
        members: subgroup ? members.filter((member) => input.nests(member.environmentId)) : members,
      });
      const key = destinations
        .map(({ projectRef, projectLabel, environmentLabel }) =>
          [projectRef.environmentId, projectRef.projectId, projectLabel, environmentLabel].join(
            "\u0000",
          ),
        )
        .join("\n");
      const prior = previous.get(groupId);
      next.set(groupId, prior?.key === key ? prior : { key, destinations });
    }
    previous = next;
    return (groupId: string) => next.get(groupId)?.destinations ?? NO_DESTINATIONS;
  };
}

export interface ThreadGroupParentTarget {
  readonly group: ThreadGroup;
  readonly destinations: readonly ThreadGroupDestination[];
}

const NO_PARENTS: readonly ThreadGroupParentTarget[] = [];

/**
 * fork: 嵌套分组。平铺标题的列表从子组进入父组：各级父组和它们的新会话目标，最近的在前。
 * 内容不变时返回同一数组，标题行不重复渲染。
 */
export function createThreadGroupParentsCache() {
  const previous = new Map<string, { key: string; parents: readonly ThreadGroupParentTarget[] }>();
  return (
    group: ThreadGroup,
    destinationsOf: (groupId: string) => readonly ThreadGroupDestination[],
  ) => {
    if (!group.parents?.length) return NO_PARENTS;
    const parents = threadGroupAncestors(group).map((parent) => ({
      group: parent,
      destinations: destinationsOf(parent.id),
    }));
    const key = JSON.stringify(parents);
    const prior = previous.get(group.id);
    if (prior?.key === key) return prior.parents;
    previous.set(group.id, { key, parents });
    return parents;
  };
}
