import type { CollisionDetection, DragMoveEvent } from "@dnd-kit/core";
import { pinOrderKeyBetween } from "@t3tools/client-runtime/state/thread-sort";

import { planSidebarGroupMove, sidebarRowInGroup, type SidebarListItem } from "../Sidebar.logic";

type Heading = Extract<SidebarListItem, { kind: "group" }>;
type GroupDropPlacement = "before" | "inside" | "after";
export type SidebarGroupDrop = {
  readonly id: string;
  readonly placement: GroupDropPlacement;
};

export function sidebarGroupDropFromEvent(event: DragMoveEvent): SidebarGroupDrop | undefined {
  const collision = event.collisions?.[0];
  if (!collision) return undefined;
  const placement = collision.data?.groupPlacement;
  if (placement === "before" || placement === "inside" || placement === "after") {
    return { id: String(collision.id), placement };
  }
}

export function sidebarGroupCollision(
  items: readonly SidebarListItem[],
  source: Heading,
  { pointerCoordinates, droppableRects }: Parameters<CollisionDetection>[0],
  valid: (drop: SidebarGroupDrop) => boolean,
): ReturnType<CollisionDetection> {
  if (!pointerCoordinates) return [];
  const { y } = pointerCoordinates;
  const hovered = items.find((item) => {
    if (item.kind === "marker" || item.section !== source.section) return false;
    const rect = droppableRects.get(item.key);
    return rect !== undefined && y >= rect.top && y <= rect.bottom + 1;
  });
  if (
    !hovered ||
    hovered.kind === "marker" ||
    hovered === source ||
    sidebarRowInGroup(hovered, source.group)
  )
    return [];
  const rect = droppableRects.get(hovered.key)!;
  const ratio = (y - rect.top) / rect.height;
  // 组员行优先对应来源的同级组，路过别人的子组时不改父组。
  const chain = items.filter(
    (item): item is Heading =>
      item.kind === "group" &&
      item.section === hovered.section &&
      (item.group === hovered.group || hovered.within?.includes(item.group) === true),
  );
  const parent = source.within?.at(-1);
  const target =
    hovered.kind === "group"
      ? hovered
      : (chain.find((item) => item.within?.at(-1) === parent) ?? chain.at(-1));
  if (!target) return [];
  // 停在上级组自己的会话上不算拖出，移出要对准上级组头的边缘。
  if (hovered !== target && source.within?.includes(target.group)) return [];
  const placement =
    hovered === target
      ? ratio < 0.32
        ? "before"
        : ratio > 0.68
          ? "after"
          : "inside"
      : y < (droppableRects.get(source.key)?.top ?? y)
        ? "before"
        : "after";
  return valid({ id: target.key, placement })
    ? [{ id: target.key, data: { groupPlacement: placement } }]
    : [];
}

export function sidebarGroupDropIndicator(
  items: readonly SidebarListItem[],
  drop: SidebarGroupDrop,
  list: HTMLElement,
) {
  const index = items.findIndex((item) => item.kind === "group" && item.key === drop.id);
  const heading = items[index];
  if (heading?.kind !== "group") return null;
  let anchor = heading.key;
  if (drop.placement === "after") {
    for (let i = index + 1; i < items.length && sidebarRowInGroup(items[i], heading.group); i++) {
      const item = items[i]!;
      if (item.kind === "group" || (item.kind === "thread" && !item.hidden)) anchor = item.key;
    }
  }
  const row = list.querySelector(`[data-sidebar-row="${CSS.escape(anchor)}"]`)?.closest("li");
  if (!row) return null;
  return {
    placement: drop.placement,
    targetId: heading.key,
    depth: heading.within?.length ?? 0,
    top: drop.placement === "after" ? row.offsetTop + row.offsetHeight : row.offsetTop,
    height: row.offsetHeight,
  };
}

export function sidebarGroupDropOrder(
  items: readonly SidebarListItem[],
  source: Heading,
  target: Heading,
  after: boolean,
) {
  const rows = items.filter(
    (item): item is Extract<SidebarListItem, { kind: "thread" }> =>
      item.kind === "thread" && item.section === source.section,
  );
  const members = rows.filter((item) => sidebarRowInGroup(item, source.group));
  const rest = rows.filter((item) => !sidebarRowInGroup(item, source.group));
  const inTarget = (item: SidebarListItem) => sidebarRowInGroup(item, target.group);
  const at = after ? rest.findLastIndex(inTarget) + 1 : rest.findIndex(inTarget);
  rest.splice(at, 0, ...members);
  return rest.map(({ key }) => key);
}

/** 位置取同级组最早的有效排序键，组主可以排首行而不占用这个键。 */
export function planSidebarGroupPlacement(input: {
  readonly source: Heading;
  readonly target: Heading;
  readonly placement: GroupDropPlacement;
  readonly allowedParents: ReadonlySet<string | null>;
  /** 排序键所属分区的完整列表，包括过滤掉的成员。 */
  readonly ids: readonly string[];
  readonly paths: ReadonlyMap<string, readonly string[]>;
  readonly keys: ReadonlyMap<string, string | null>;
  readonly reorderable: ReadonlySet<string>;
  readonly compare: (left: string, right: string) => number;
}) {
  const { source, target, placement, ids, paths, keys, reorderable, compare } = input;
  const section = source.section;
  if (section !== target.section || (section !== "pinned" && section !== "active")) return null;
  if (source.group === target.group || target.within?.includes(source.group)) return null;
  const parentPath =
    placement === "inside" ? [...(target.within ?? []), target.group] : (target.within ?? []);
  const parentId = parentPath.at(-1) ?? null;
  const reparent = parentId !== (source.within?.at(-1) ?? null);
  if (reparent && !input.allowedParents.has(parentId)) return null;

  const members = ids.filter((id) => paths.get(id)?.includes(source.group)).sort(compare);
  if (members.some((id) => !reorderable.has(id))) return null;
  // 组头中央只选父组。只有上、下沿才指定同级组的排序位置。
  if (placement === "inside")
    return reparent ? { section, parentId, reparent, assignments: [] } : null;
  if (members.length === 0) return null;
  if (
    members.some((id) => {
      const key = keys.get(id);
      return key == null || pinOrderKeyBetween(null, key) === null;
    })
  )
    return null;

  const groupUnit = (id: string) => `group:${id}`;
  const siblings = (path: readonly string[], excludeSource = false) => {
    const anchors = new Map<string, string>();
    for (const id of ids) {
      const chain = paths.get(id) ?? [];
      if (excludeSource && chain.includes(source.group)) continue;
      if (!path.every((group, index) => chain[index] === group)) continue;
      const group = chain[path.length];
      // 顶层未分组会话单独排列，不参与组的排序边界。
      if (group === undefined && path.length === 0) continue;
      const unit = group === undefined ? `thread:${id}` : groupUnit(group);
      const prior = anchors.get(unit);
      if (prior === undefined || compare(id, prior) < 0) anchors.set(unit, id);
    }
    return [...anchors].sort(([, left], [, right]) => compare(left, right));
  };
  const current = siblings(parentPath);
  const sourceUnit = groupUnit(source.group);
  const from = current.findIndex(([unit]) => unit === sourceUnit);
  const rest = current.filter(([unit]) => unit !== sourceUnit);
  const targetIndex = rest.findIndex(([unit]) => unit === groupUnit(target.group));
  if (targetIndex < 0) return null;
  const to = targetIndex + Number(placement === "after");
  if (!reparent && from === to) return null;
  let before = rest[to - 1]?.[1] ?? null;
  let after = rest[to]?.[1] ?? null;
  // 边上没有兄弟组时，尽量留在外层组和它相邻的组之间。
  for (let depth = parentPath.length - 1; depth >= 0 && (!before || !after); depth--) {
    const outer = siblings(parentPath.slice(0, depth), true);
    const at = outer.findIndex(([unit]) => unit === groupUnit(parentPath[depth]!));
    if (at < 0) continue;
    const previous = outer[at - 1]?.[1];
    const next = outer[at + 1]?.[1];
    if (!before && previous && (!after || compare(previous, after) < 0)) before = previous;
    if (!after && next && (!before || compare(before, next) < 0)) after = next;
  }
  const assignments = planSidebarGroupMove({
    members,
    target: { section, bounds: { before, after } },
    keysById: keys,
    reorderableKeys: reorderable,
  });
  return assignments && { section, parentId, reparent, assignments };
}
