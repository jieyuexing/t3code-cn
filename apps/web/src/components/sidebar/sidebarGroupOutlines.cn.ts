// fork: 嵌套分组在侧栏里的轮廓：每个组一项，行缩进、底色、折叠和拖动都从这里读。
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  threadGroupChain,
  threadGroupSubtrees,
  threadGroupTree,
} from "@t3tools/client-runtime/state/thread-group-tree";
import { threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

import type { SidebarListItem, SidebarSection } from "../Sidebar.logic";

type Thread = EnvironmentThreadShell;

export interface SidebarGroupOutline {
  readonly id: string;
  readonly group: ThreadGroup;
  /** Ancestor group ids, outermost first. Working lists leaf groups only, so it has none. */
  readonly within: readonly string[];
  /** The outermost group, which draws one tint behind its subgroups and moves with them. */
  readonly root: SidebarGroupOutline;
  /** The last shown row of the outermost group. Set on the root. */
  readonly lastRow: string | null;
  /** The group's threads in this section, subgroups included. */
  readonly members: readonly Thread[];
  /** The Settled page lists only some of the group's loaded settled threads. */
  readonly partial: boolean;
  readonly section: SidebarSection;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly sharedWakeAt: string | null;
  /** Two devices moved this group, or one it is in, into each other. */
  readonly conflict: boolean;
}
type Draft = { -readonly [K in keyof SidebarGroupOutline]: SidebarGroupOutline[K] };
type Outlines = ReadonlyMap<string, SidebarGroupOutline>;

const threadKey = (t: Thread) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id));

/** The headings a thread row lists under, outermost first, and whether a collapsed one hides it. */
function rowHeadings(thread: Thread, leaf: SidebarGroupOutline, byId: Outlines) {
  const chain = leaf.within
    .map((groupId) => byId.get(`group:${leaf.section}:${groupId}`)!)
    .concat(leaf);
  const closed = chain.findIndex((outline) => outline.collapsed);
  const shown = closed < 0 ? chain : chain.slice(0, closed + 1);
  return { starts: shown.filter(({ members }) => members[0] === thread), hidden: closed >= 0 };
}

/** One outline for each group in each section, and each thread's own group by thread key. */
export function sidebarOutlines(input: {
  readonly sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>;
  readonly isCollapsed: (section: SidebarSection, groupId: string) => boolean;
  readonly routeKey: string | null;
  readonly settledThreads: readonly Thread[];
  readonly loadedThreads: readonly Thread[];
}) {
  const { routeKey } = input;
  const tree = threadGroupTree(input.loadedThreads);
  const settledGroups = threadGroupSubtrees(input.settledThreads, tree);
  const byId = new Map<string, Draft>();
  const outlines = new Map<string, SidebarGroupOutline>();
  const hiddenKeys = new Set<string>();
  for (const [section, threads] of input.sections) {
    // Working's captions name each leaf group and draw no tree.
    const flat = section === "working";
    const members = flat ? threadGroups(threads) : threadGroupSubtrees(threads, tree);
    const outlineOf = (entry: ThreadGroup): Draft => {
      const id = `group:${section}:${entry.id}`;
      const existing = byId.get(id);
      if (existing) return existing;
      const group = tree.get(entry.id) ?? entry;
      const list = members.get(entry.id)!;
      const parents = flat ? [] : (group.parents ?? []).map(outlineOf);
      const wakeAt = list[0]!.snoozedUntil;
      const outline: Draft = {
        id,
        group,
        within: parents.map((parent) => parent.group.id),
        get root() {
          return parents[0] ?? outline;
        },
        lastRow: null,
        section,
        members: list,
        partial: section === "settled" && (settledGroups.get(entry.id)?.length ?? 0) > list.length,
        active: routeKey !== null && list.some((t) => threadKey(t) === routeKey),
        // Working 的组名没有折叠箭头，在跑的成员必须一直可见。
        collapsed: !flat && input.isCollapsed(section, entry.id),
        sharedWakeAt:
          section === "snoozed" && list.every((t) => t.snoozedUntil === wakeAt)
            ? (wakeAt ?? null)
            : null,
        conflict: threadGroupChain(tree, entry).some(({ id }) => tree.conflictIds.has(id)),
      };
      byId.set(id, outline);
      return outline;
    };
    for (const thread of threads) {
      if (!thread.group) continue;
      const leaf = outlineOf(thread.group);
      const key = threadKey(thread);
      const { starts, hidden } = rowHeadings(thread, leaf, byId);
      outlines.set(key, leaf);
      if (hidden) hiddenKeys.add(key);
      const last = !hidden || key === routeKey ? key : starts.at(-1)?.id;
      if (last !== undefined) byId.get(leaf.root.id)!.lastRow = last;
    }
  }
  return { outlines, hiddenKeys, byId: byId as Outlines };
}

/** A grouped thread's list rows: the headings that start at it, then its own. */
export function sidebarGroupRowItems(
  thread: Thread,
  outline: SidebarGroupOutline,
  byId: Outlines,
  routeKey: string | null,
): SidebarListItem[] {
  const key = threadKey(thread);
  const { section } = outline;
  const { starts, hidden } = rowHeadings(thread, outline, byId);
  const nesting = ({ within }: SidebarGroupOutline) => (within.length > 0 ? { within } : {});
  return [
    ...starts.map((heading) => ({
      kind: "group" as const,
      key: heading.id,
      section,
      group: heading.group.id,
      ...nesting(heading),
      ...(heading.collapsed ? { collapsed: true as const } : {}),
    })),
    {
      kind: "thread",
      key,
      section,
      group: outline.group.id,
      ...nesting(outline),
      // A collapsed group keeps the open thread's row, so the user can see where they are.
      ...(hidden && key !== routeKey ? { hidden: true } : {}),
    },
  ];
}

/** How deep a row in `outline`'s group is indented. Working draws no tree. */
export const sidebarGroupDepth = (
  section: SidebarSection,
  outline: SidebarGroupOutline | undefined,
) => (section === "working" ? 0 : (outline?.group.parents?.length ?? 0));

/** The rows under a heading that move with it: its subgroup headings and every member row. */
export function sidebarGroupBlockRows(heading: Element, outline: SidebarGroupOutline) {
  const keys = new Set(outline.members.map(threadKey));
  const rows: HTMLElement[] = [];
  for (
    let row = heading.nextElementSibling;
    row instanceof HTMLElement &&
    (keys.has(row.dataset.threadItem ?? "") ||
      row.dataset.groupWithin?.split(" ").includes(outline.group.id) === true);
    row = row.nextElementSibling
  ) {
    rows.push(row);
  }
  return rows;
}
