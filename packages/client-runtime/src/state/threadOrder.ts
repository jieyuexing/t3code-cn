import { isThreadGroupLead } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mSource, msg, type M } from "gt-i18n";

import { placeMountedRows, researchMountOrder, type ResearchLinks } from "./researchThreads.cn.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { adjacentGroupMembers, flatGroupLeadOrder, placePinnedGroups } from "./threadGroups.ts";
import { threadGroupChain, threadGroupTree } from "./threadGroupTree.cn.ts";
import { sortInboxThreadsByReturn, sortWorkingThreadsBySend } from "./threadInbox.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import {
  activeOrderKeyAt,
  activeSortKeys,
  generateSpreadPinOrderKeys,
  pinOrderKeyBetween,
  pinnedSortKeys,
  planPinnedReorder,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "./threadSort.ts";

export type ThreadMoveDestination =
  | "up"
  | "down"
  | {
      readonly targetId: string | null;
      readonly section?: "pinned" | "active" | "settled";
      readonly placement: "before" | "after";
    };

export function threadOrderAfterMove(
  orderedIds: readonly string[],
  movedId: string,
  destination: ThreadMoveDestination,
): string[] | null {
  if (typeof destination === "object" && destination.section === "settled") return null;
  const from = orderedIds.indexOf(movedId);
  if (from < 0 && (typeof destination === "string" || destination.section === undefined))
    return null;
  const result = orderedIds.filter((id) => id !== movedId);
  let to: number;
  if (typeof destination === "string") {
    to = from + (destination === "up" ? -1 : 1);
    if (to < 0 || to >= orderedIds.length) return null;
  } else {
    if (destination.targetId === null) {
      if (destination.section === undefined) return null;
      to = destination.placement === "before" ? 0 : result.length;
    } else {
      const target = result.indexOf(destination.targetId);
      if (target < 0) return null;
      to = target + (destination.placement === "after" ? 1 : 0);
    }
  }
  if (to === from) return null;
  result.splice(to, 0, movedId);
  return result;
}

export type OrderRow = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "pinOrderKey"
  | "activeOrderKey"
  | "createdAt"
  | "unsettledAt"
  | "pinnedAt"
> &
  // A group member's move is dated, so it does not drag members created before it.
  Partial<Pick<EnvironmentThreadShell, "activeOrderAt">> &
  Partial<Pick<EnvironmentThreadShell, "group" | "groupLeadId">>;

/**
 * 展示首行可以是组主，实际位置取整棵子树最早的有效排序键。
 * 组位同时保留下一位，拖走实际占位行时可把原键交给继任者。
 */
export function createThreadGroupOrder<T extends OrderRow>(input: {
  readonly rows: readonly T[];
  readonly section: "pinned" | "active";
  readonly keys: ReadonlyMap<string, string | null>;
  readonly tree: ReturnType<typeof threadGroupTree>;
}) {
  const fixed = new Set<string>();
  const affected = new Set<string>();
  const paths = new Map<string, readonly string[]>();
  const places = new Map<string, string[]>();
  const rowsById = new Map(input.rows.map((row) => [rowId(row), row]));
  const compare = (a: string, b: string) => {
    const left = input.keys.get(a) ?? null;
    const right = input.keys.get(b) ?? null;
    if (left === right) {
      const l = rowsById.get(a)!;
      const r = rowsById.get(b)!;
      return l.id.localeCompare(r.id) || l.environmentId.localeCompare(r.environmentId);
    }
    if (left == null) return 1;
    if (right == null) return -1;
    return left < right ? -1 : 1;
  };
  for (const row of input.rows) {
    const id = rowId(row);
    if (!row.group) continue;
    const path = threadGroupChain(input.tree, row.group).map(({ id }) => id);
    paths.set(id, path);
    if (isThreadGroupLead(row)) {
      fixed.add(id);
      for (const group of path) affected.add(group);
    }
    if (input.section === "pinned" && row.pinnedAt == null) continue;
    for (const group of path) {
      const place = places.get(group) ?? [];
      place.push(id);
      place.sort(compare);
      if (place.length > 2) place.pop();
      places.set(group, place);
    }
  }
  return {
    fixed,
    affected,
    paths,
    compare,
    anchor: (group: string, excluding?: string) =>
      places.get(group)?.find((id) => id !== excluding) ?? null,
    heir: (id: string) => {
      const root = paths.get(id)?.find((group) => places.get(group)?.[0] === id);
      return root === undefined ? null : (places.get(root)?.[1] ?? null);
    },
  };
}

/**
 * The list keeps a group's members together at its first member's place, so
 * Move up and Move down step over a whole group instead of one of its rows.
 */
function resolveStep(
  ordered: readonly OrderRow[],
  movedId: string,
  direction: ThreadMoveDestination,
  index = ordered.findIndex((row) => rowId(row) === movedId),
): { readonly movedId: string; readonly destination: ThreadMoveDestination } | null {
  const moved = ordered[index];
  if (moved && isThreadGroupLead(moved)) return null;
  if (typeof direction !== "string") {
    if (moved?.group && direction.placement === "before") {
      const target = ordered.find((row) => rowId(row) === direction.targetId);
      if (target?.group?.id === moved.group.id && isThreadGroupLead(target)) return null;
    }
    return { movedId, destination: direction };
  }
  if (index < 0) return null;
  const groupAt = (at: number) => ordered[at]?.group?.id;
  const lead = (at: number) => {
    let start = at;
    while (groupAt(start) !== undefined && groupAt(start - 1) === groupAt(start)) start -= 1;
    return start;
  };
  const group = groupAt(index);
  if (direction === "up") {
    if (index === 0) return null;
    const previous = ordered[index - 1]!;
    if (group !== undefined && previous.group?.id === group && isThreadGroupLead(previous))
      return null;
    const above = group !== undefined && groupAt(index - 1) === group ? index - 1 : lead(index - 1);
    const targetId = rowId(ordered[above]!);
    return above === index - 1
      ? { movedId, destination: "up" }
      : { movedId, destination: { targetId, placement: "before" } };
  }
  const next = ordered[index + 1];
  if (next === undefined) return null;
  if (group !== undefined) {
    if (isThreadGroupLead(next)) return null;
    // The group stays at its first member's place: a row moving into the lead takes it.
    if (groupAt(index + 1) === group)
      return lead(index) === index
        ? { movedId: rowId(next), destination: "up" }
        : { movedId, destination: "down" };
    return {
      movedId: rowId(next),
      destination: { targetId: rowId(ordered[lead(index)]!), placement: "before" },
    };
  }
  let last = index + 1;
  while (groupAt(last) !== undefined && groupAt(last + 1) === groupAt(last)) last += 1;
  return last === index + 1
    ? { movedId, destination: "down" }
    : { movedId, destination: { targetId: rowId(ordered[last]!), placement: "after" } };
}

export interface PendingThreadOrder {
  readonly section: "pinned" | "active";
  readonly orderedIds: readonly string[];
  readonly before: ReadonlyMap<string, ReturnType<typeof savedOrder>>;
  readonly assignments: ReadonlyMap<string, string>;
  readonly confirmed: ReadonlySet<string>;
  readonly commandsComplete: boolean;
}

function rowId(row: OrderRow): string {
  return `${row.environmentId}:${row.id}`;
}

function storedKey(row: OrderRow, section: PendingThreadOrder["section"]) {
  return (section === "pinned" ? row.pinOrderKey : row.activeOrderKey) ?? null;
}

/** What a row saves: our own writes change only `key`, so any other difference is external. */
function savedOrder(row: OrderRow, section: PendingThreadOrder["section"]) {
  return {
    key: storedKey(row, section),
    anchor: section === "pinned" ? (row.pinnedAt ?? "") : (row.unsettledAt ?? row.createdAt),
    group: row.group?.id ?? null,
    lead: isThreadGroupLead(row),
  };
}

/** Each row's sort key. Active keys depend on the row's group, hence the whole list. */
function sortKeys(
  rows: readonly OrderRow[],
  section: PendingThreadOrder["section"],
  context: readonly OrderRow[] = rows,
): ReadonlyMap<OrderRow, string | null> {
  return section === "active"
    ? activeSortKeys(rows, undefined, context)
    : new Map(rows.map((row) => [row, storedKey(row, section)]));
}

interface ThreadMovePlanInput {
  readonly mountedTo?: ReadonlyMap<string, string> | undefined;
  readonly ordered: readonly OrderRow[];
  readonly allThreads?: readonly OrderRow[];
  readonly pinnedFollowers?: readonly OrderRow[];
  readonly section: PendingThreadOrder["section"];
  readonly reorderableEnvironmentIds: ReadonlySet<EnvironmentId>;
}

const NO_MOUNTS: ReadonlyMap<string, string> = new Map();

/**
 * 子会话只能和同一主会话下的兄弟换位。`order` 重排 `siblings`，原有的键按新顺序重新分配，
 * 主会话、其他行和整组的位置都不变。没手排过的兄弟也写入键，否则它会跟着别人的键移动。
 */
export function planMountedReorder(input: {
  readonly siblings: readonly string[];
  readonly order: readonly string[];
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly writable: ReadonlySet<string>;
}) {
  const { siblings, order, keysById, writable } = input;
  const keys = new Set(siblings.flatMap((id) => keysById.get(id) ?? []));
  if (keys.size !== siblings.length || order.some((id) => !writable.has(id))) return null;
  return order.map((id, index) => ({ id, orderKey: keysById.get(siblings[index]!)! }));
}

function createGroupLeadMovePlanner(input: ThreadMovePlanInput) {
  const context = input.allThreads ?? input.ordered;
  const pinned = input.section === "pinned";
  const followers = pinned ? (input.pinnedFollowers ?? []) : [];
  const leads = [...input.ordered, ...followers].filter(isThreadGroupLead);
  const parents = input.mountedTo ?? NO_MOUNTS;
  if (leads.length === 0 && parents.size === 0) return null;
  const following = new Set(followers.map(rowId));
  const tree = threadGroupTree(context);
  const sortedPins = followers.length
    ? sortPinnedThreadsByOrderKey([...input.ordered, ...followers])
    : null;
  const displayed = sortedPins
    ? placeMountedRows(flatGroupLeadOrder(adjacentGroupMembers(sortedPins), tree), parents)
    : input.ordered;
  const orderedById = new Map(displayed.map((row) => [rowId(row), row]));
  // 子会话的键仍参与整组定位，但和组主一样不能单独移动。
  const fixed = new Set([...leads.map(rowId), ...parents.keys()]);

  const keys = new Map(context.map((row) => [rowId(row), storedKey(row, input.section)]));
  const effective = pinned
    ? pinnedSortKeys(displayed)
    : sortKeys(input.ordered, input.section, context);
  for (const [row, key] of effective) keys.set(rowId(row), key);
  const keylessPinRank =
    pinned && [...effective.values()].includes(null)
      ? new Map(
          (sortedPins ?? sortPinnedThreadsByOrderKey(input.ordered)).map((row, index) => [
            rowId(row),
            index,
          ]),
        )
      : null;
  const compareMembers = (left: string, right: string) =>
    keylessPinRank
      ? keylessPinRank.get(left)! - keylessPinRank.get(right)!
      : compareKeys(left, right);
  const compareKeys = (left: string, right: string) => {
    const a = keys.get(left)!;
    const b = keys.get(right)!;
    if (a !== b) return a === null ? 1 : b === null || a < b ? -1 : 1;
    const l = orderedById.get(left)!;
    const r = orderedById.get(right)!;
    return l.id.localeCompare(r.id) || l.environmentId.localeCompare(r.environmentId);
  };
  const writable = new Set(
    context
      .filter(
        (row) =>
          input.reorderableEnvironmentIds.has(row.environmentId) && !following.has(rowId(row)),
      )
      .map(rowId),
  );
  const taken = new Set(keys.values());
  type Unit = {
    group: string | undefined;
    members: string[];
    keyMembers: string[];
    position: number;
    firstOrdinary?: string;
    anchors: string[];
    allWritable: boolean;
  };
  const positionedGroups = new Set(
    input.ordered.flatMap((row) => (row.group ? [row.group.id] : [])),
  );
  const displayOnlyGroups = new Map<string, OrderRow[]>();
  const byUnit = new Map<string, Unit>();
  const unitByMember = new Map<string, Unit>();
  const direct = new Map<string, string[]>();
  const units: Unit[] = [];
  const indexInGroup = new Map<string, number>();
  for (const row of displayed) {
    const id = rowId(row);
    const group = row.group?.id;
    if (group !== undefined && following.has(id) && !positionedGroups.has(group)) {
      const members = displayOnlyGroups.get(group) ?? [];
      members.push(row);
      displayOnlyGroups.set(group, members);
      continue;
    }
    const unitKey = group === undefined ? `thread:${id}` : `group:${group}`;
    let unit = byUnit.get(unitKey);
    if (!unit) {
      unit = {
        group,
        members: [],
        keyMembers: [],
        anchors: [],
        position: units.length,
        allWritable: true,
      };
      units.push(unit);
      byUnit.set(unitKey, unit);
    }
    unit.members.push(id);
    unitByMember.set(id, unit);
    if (following.has(id)) continue;
    unit.keyMembers.push(id);
    if (!pinned || row.pinnedAt != null || group === undefined) {
      unit.anchors.push(id);
      unit.anchors.sort(compareMembers);
      if (unit.anchors.length > 2) unit.anchors.pop();
    }
    unit.allWritable &&= writable.has(id);
    if (
      !fixed.has(id) &&
      (unit.firstOrdinary === undefined || compareMembers(id, unit.firstOrdinary) < 0)
    )
      unit.firstOrdinary = id;
    if (row.group && !fixed.has(id)) {
      const siblings = direct.get(row.group.id) ?? [];
      indexInGroup.set(id, siblings.length);
      siblings.push(id);
      direct.set(row.group.id, siblings);
    }
  }
  const firstLoose = units.find((unit) => unit.group === undefined)?.position ?? units.length;
  const unitOf = (id: string) => unitByMember.get(id);
  const unitAnchor = (unit: Unit | undefined, except?: string) =>
    unit?.anchors.find((id) => id !== except) ?? null;
  const sameLane = (left: Unit, right: Unit) =>
    pinned || (left.group === undefined) === (right.group === undefined);
  // 组主父组可以被其子组提前显示。排序单位仍是直属分组，回填校验覆盖这段显示依赖。
  const visibleLeadGroups = new Set(leads.map((row) => row.group!.id));
  // 没有自有置顶成员的组随首个可排序子组显示。拖到其标题时也使用这个位置。
  const displayOnlyTargets = new Map<string, Unit>();
  const placement = units.map((unit) => {
    const anchor = unitAnchor(unit);
    if (!sortedPins) return anchor;
    return unit.members.reduce(
      (first, id) => (first === null || compareMembers(id, first) < 0 ? id : first),
      anchor,
    );
  });
  const latestParent = units.map(() => -1);
  const earliestChild = units.map(() => units.length);
  const dependencyEnds = units.map((_, index) => index);
  for (const unit of units) {
    if (unit.group === undefined) continue;
    for (const parent of tree.get(unit.group)?.parents ?? []) {
      if (!visibleLeadGroups.has(parent.id)) continue;
      const owner = byUnit.get(`group:${parent.id}`);
      if (!owner) {
        if (displayOnlyGroups.has(parent.id) && !displayOnlyTargets.has(parent.id))
          displayOnlyTargets.set(parent.id, unit);
        continue;
      }
      const child = placement[unit.position]!;
      const parentRow = placement[owner.position]!;
      if (child !== null && (parentRow === null || compareMembers(child, parentRow) < 0))
        placement[owner.position] = child;
      latestParent[unit.position] = Math.max(latestParent[unit.position]!, owner.position);
      earliestChild[owner.position] = Math.min(earliestChild[owner.position]!, unit.position);
      dependencyEnds[owner.position] = Math.max(dependencyEnds[owner.position]!, unit.position);
    }
  }
  const dependencyStarts: number[] = [];
  for (let start = 0; start < units.length;) {
    let end = dependencyEnds[start]!;
    for (let pos = start + 1; pos <= end; pos += 1) end = Math.max(end, dependencyEnds[pos]!);
    for (let pos = start; pos <= end; pos += 1) {
      dependencyStarts[pos] = start;
      dependencyEnds[pos] = end;
    }
    start = end + 1;
  }
  const edge = (at: number, lane: Unit | undefined) => {
    const neighbor = units[at];
    return neighbor && (!lane || sameLane(neighbor, lane)) ? placement[at]! : null;
  };
  // oxlint-disable-next-line effecttsgo/global-date -- Use the wall clock at drop time, as the web sidebar does.
  const topKey = pinned ? null : activeOrderKeyAt(Date.now());
  const tryBetween = (before: string | null, upper: string | null) => {
    const lower =
      before === null && topKey !== null && (upper === null || topKey < upper) ? topKey : before;
    let key = pinOrderKeyBetween(lower, upper);
    while (key !== null && taken.has(key)) key = pinOrderKeyBetween(key, upper);
    return key;
  };
  const keyBounds = (from: string | null, to: string | null) => {
    const lower = from === null ? null : keys.get(from);
    const upper = to === null ? null : keys.get(to);
    if (
      lower === undefined ||
      upper === undefined ||
      (from !== null && lower === null) ||
      (!pinned && to !== null && upper === null)
    )
      return null;
    return { lower, upper };
  };
  const bounded = (ids: readonly string[], from: string | null, to: string | null) => {
    if (ids.length === 0 || ids.some((id) => !writable.has(id))) return null;
    const bounds = keyBounds(from, to);
    if (!bounds) return null;
    let { lower } = bounds;
    const { upper } = bounds;
    const assignments = [];
    for (const id of ids) {
      const orderKey = tryBetween(lower, upper);
      if (!orderKey) return null;
      assignments.push({ id, orderKey });
      lower = orderKey;
    }
    return assignments;
  };
  // Rebalance only the necessary side of a tied or keyless run of loose pins.
  // The run bounds and counts also let the menus check it without building each move's writes.
  const loosePinRuns = new Map<number, { start: number; end: number }>();
  const unwritable = [0];
  if (pinned) {
    for (const unit of units) {
      const id = unit.members[0]!;
      unwritable.push(unwritable[unit.position]! + Number(!writable.has(id)));
      if (unit.group !== undefined) continue;
      const previous = loosePinRuns.get(unit.position - 1);
      const run =
        previous && keys.get(units[unit.position - 1]!.members[0]!) === keys.get(id)
          ? previous
          : { start: unit.position, end: unit.position };
      run.end = unit.position;
      loosePinRuns.set(unit.position, run);
    }
  }
  const placeLoosePin = (id: string, slot: number, probe: boolean) => {
    if (!writable.has(id)) return null;
    const before = unitAnchor(units[slot - 1]);
    const after = unitAnchor(units[slot]);
    const lower = before === null ? null : keys.get(before);
    const upper = after === null ? null : keys.get(after);
    if (lower === undefined || upper === undefined) return null;
    // An absent upper key is the edge of the keyed shelf; a keyless lower row must move too.
    if ((before === null || lower !== null) && upper === null) {
      const orderKey = tryBetween(lower, null);
      return orderKey === null ? null : [{ id, orderKey }];
    }
    if (lower !== upper) return null;
    const left = loosePinRuns.get(slot - 1);
    const right = loosePinRuns.get(slot);
    const write = (
      start: number,
      end: number,
      lowerId: string | null,
      upperId: string | null,
      side: "left" | "right",
    ) => {
      if (unwritable[end]! !== unwritable[start]!) return null;
      const lowerKey = lowerId === null ? null : keys.get(lowerId);
      const upperKey = upperId === null ? null : keys.get(upperId);
      if (
        lowerKey === undefined ||
        upperKey === undefined ||
        (lowerId !== null && lowerKey === null)
      )
        return null;
      if (probe) return tryBetween(lowerKey, upperKey) === null ? null : [];
      const ids = units
        .slice(start, end)
        .map((unit) => unit.members[0]!)
        .filter((member) => member !== id);
      if (side === "left") ids.push(id);
      else ids.unshift(id);
      return bounded(ids, lowerId, upperKey === null ? null : upperId);
    };
    const leftPlan = () =>
      left ? write(left.start, slot, unitAnchor(units[left.start - 1]), after, "left") : null;
    const rightPlan = () =>
      right && lower !== null
        ? write(slot, right.end + 1, before, unitAnchor(units[right.end + 1]), "right")
        : null;
    const smallerLeft = left && (!right || slot - left.start <= right.end - slot + 1);
    // Keyless runs sort after all keyed rows, so only their left side can move into the keyed shelf.
    return lower === null || smallerLeft
      ? (leftPlan() ?? rightPlan())
      : (rightPlan() ?? leftPlan());
  };
  const placeAt = (ids: readonly string[], slot: number, lane: Unit | undefined, probe: boolean) =>
    bounded(ids, edge(slot - 1, lane), edge(slot, lane)) ??
    (pinned && lane !== undefined && lane.group === undefined && ids.length === 1
      ? placeLoosePin(ids[0]!, slot, probe)
      : null);
  const placeWholeUnit = (unit: Unit, slot: number, probe: boolean) => {
    if (!unit.allWritable) return null;
    if (unit.keyMembers.length === 1) return placeAt(unit.keyMembers, slot, unit, probe);
    if (probe) {
      const bounds = keyBounds(edge(slot - 1, unit), edge(slot, unit));
      return bounds && tryBetween(bounds.lower, bounds.upper) !== null ? [] : null;
    }
    return placeAt([...unit.keyMembers].sort(compareMembers), slot, unit, probe);
  };
  const moveInGroup = (id: string, targetId: string, after: boolean) => {
    const group = orderedById.get(id)?.group?.id;
    const unit = unitOf(id);
    if (group === undefined || unit === undefined) return null;
    const members = direct.get(group)!;
    const from = indexInGroup.get(id)!;
    const to = indexInGroup.get(targetId);
    if (
      to === undefined ||
      members[to] !== targetId ||
      from === to ||
      from === to + (after ? 1 : -1)
    )
      return null;
    const step = after ? 1 : -1;
    const neighbor = members[to + step] ?? null;
    const siblingBefore = after ? targetId : neighbor;
    const siblingAfter = after ? neighbor : targetId;
    const groupAnchor = unitAnchor(unit, id);
    const anchorBefore =
      groupAnchor !== null &&
      groupAnchor !== siblingAfter &&
      (siblingAfter === null || compareMembers(groupAnchor, siblingAfter) < 0)
        ? groupAnchor
        : null;
    const previousUnit = edge(unit.position - 1, unit);
    const before = siblingBefore ?? anchorBefore ?? previousUnit;
    const leavesAnchor = after || (sortedPins !== null && siblingBefore !== null);
    const heir = leavesAnchor && unitAnchor(unit) === id ? groupAnchor : null;
    if (heir === null) return bounded([id], before, siblingAfter);
    const inherited = keys.get(id);
    const lower = before === heir ? inherited : before === null ? null : keys.get(before);
    const upper =
      siblingAfter === heir ? inherited : siblingAfter === null ? null : keys.get(siblingAfter);
    if (
      inherited == null ||
      lower === undefined ||
      upper === undefined ||
      !writable.has(heir) ||
      !writable.has(id)
    )
      return null;
    const orderKey = tryBetween(lower, upper);
    return orderKey === null
      ? null
      : [
          { id, orderKey },
          { id: heir, orderKey: inherited },
        ];
  };
  const moveUnitBefore = (unit: Unit, target: Unit, probe: boolean) => {
    const moved = unit.firstOrdinary;
    // Replacing the first ordinary member with a later writable one changes the group itself.
    return moved === undefined || !sameLane(unit, target)
      ? null
      : placeAt([moved], target.position, unit, probe);
  };
  const planDirect = (id: string, destination: ThreadMoveDestination, probe: boolean) => {
    const unit = unitOf(id);
    if (!writable.has(id) || (unit !== undefined && fixed.has(id))) return null;
    if (typeof destination !== "string") {
      if (destination.section === "settled") return null;
      const target =
        destination.targetId === null ? undefined : dropTargetUnit(destination.targetId);
      if (!target && destination.targetId !== null) return null;
      const after = destination.placement === "after";
      const directGroup = orderedById.get(id)?.group?.id;
      if (
        target &&
        destination.targetId &&
        directGroup !== undefined &&
        orderedById.get(destination.targetId)?.group?.id === directGroup
      ) {
        const beforeFirst = fixed.has(destination.targetId);
        const targetId = beforeFirst ? direct.get(directGroup)?.[0] : destination.targetId;
        return targetId === undefined ? null : moveInGroup(id, targetId, !beforeFirst && after);
      }
      if (unit === target && unit !== undefined) return null;
      let slot = target ? target.position + (after ? 1 : 0) : after ? units.length : 0;
      if (unit && !pinned)
        slot = unit.group === undefined ? Math.max(slot, firstLoose) : Math.min(slot, firstLoose);
      if (unit && (slot === unit.position || slot === unit.position + 1)) return null;
      if (unit && target && !after && unit.position > target.position && sameLane(unit, target))
        return moveUnitBefore(unit, target, probe);
      return unit ? placeWholeUnit(unit, slot, probe) : placeAt([id], slot, undefined, probe);
    }
    if (!unit) return null;
    const group = orderedById.get(id)?.group?.id;
    const siblings = group === undefined ? undefined : direct.get(group);
    const at = indexInGroup.get(id);
    if (at !== undefined && siblings) {
      const adjacent = siblings[at + (destination === "up" ? -1 : 1)];
      if (adjacent !== undefined) {
        return destination === "down" && at === 0
          ? (moveInGroup(adjacent, id, false) ?? moveInGroup(id, adjacent, true))
          : moveInGroup(id, adjacent, destination === "down");
      }
    }
    const adjacentUnit = units[unit.position + (destination === "up" ? -1 : 1)];
    if (!adjacentUnit || !sameLane(unit, adjacentUnit)) return null;
    return destination === "up"
      ? moveUnitBefore(unit, adjacentUnit, probe)
      : (moveUnitBefore(adjacentUnit, unit, probe) ??
          placeWholeUnit(unit, adjacentUnit.position + 1, probe));
  };

  const dropTargetUnit = (id: string) => {
    const group = orderedById.get(id)?.group?.id;
    return unitOf(id) ?? (group === undefined ? undefined : displayOnlyTargets.get(group));
  };

  const relatedDisplayRows = new Map<string, OrderRow[]>();
  const addRelatedRows = (group: string, rows: readonly OrderRow[]) => {
    const related = relatedDisplayRows.get(group) ?? [];
    related.push(...rows);
    relatedDisplayRows.set(group, related);
  };
  for (const [group, rows] of displayOnlyGroups) {
    for (const { id } of tree.get(group)?.parents ?? []) {
      if (visibleLeadGroups.has(id) && positionedGroups.has(id)) addRelatedRows(id, rows);
    }
  }
  if (displayOnlyGroups.size > 0) {
    for (const group of positionedGroups) {
      for (const { id } of tree.get(group)?.parents ?? []) {
        const rows = displayOnlyGroups.get(id);
        if (rows && visibleLeadGroups.has(id)) addRelatedRows(group, rows);
      }
    }
  }

  const canWriteKey = (id: string) =>
    writable.has(id) && (!pinned || orderedById.get(id)?.pinnedAt != null);
  const groupsWithImplicitKeys = new Set(
    displayed.flatMap((row) =>
      row.group && storedKey(row, input.section) === null ? [row.group.id] : [],
    ),
  );
  const contextualRows = new Map<string, OrderRow[]>();
  for (const row of context) {
    if (!row.group) continue;
    const rows = contextualRows.get(row.group.id) ?? [];
    rows.push(row);
    contextualRows.set(row.group.id, rows);
  }
  const followsChildPlacement = (unit: Unit) => {
    if (!sortedPins) return false;
    const own = unitAnchor(unit);
    const displayedAnchor = placement[unit.position];
    return (
      (own === null || keys.get(own) === null) &&
      displayedAnchor != null &&
      unitOf(displayedAnchor)?.position !== unit.position
    );
  };
  const anchorKeys = placement.map((id) => (id === null ? null : (keys.get(id) ?? null)));
  const tiedStart: number[] = [];
  const tiedEnd: number[] = [];
  const blocked = [0];
  const blockedKeepingPromoted = [0];
  for (const unit of units) {
    const pos = unit.position;
    const previous = units[pos - 1];
    tiedStart.push(
      previous && sameLane(previous, unit) && anchorKeys[pos] === anchorKeys[pos - 1]
        ? tiedStart[pos - 1]!
        : pos,
    );
    const unwritable = unit.keyMembers.some((id) => !canWriteKey(id));
    blocked.push(blocked[pos]! + Number(unwritable));
    blockedKeepingPromoted.push(
      blockedKeepingPromoted[pos]! + Number(unwritable && !followsChildPlacement(unit)),
    );
  }
  for (let pos = units.length - 1; pos >= 0; pos -= 1) {
    const next = units[pos + 1];
    tiedEnd[pos] =
      next && sameLane(units[pos]!, next) && anchorKeys[pos] === anchorKeys[pos + 1]
        ? tiedEnd[pos + 1]!
        : pos;
  }
  const boundary = (pos: number, unit: Unit) =>
    units[pos] && sameLane(units[pos]!, unit) ? pos : null;
  const keyAt = (pos: number | null) => (pos === null ? null : anchorKeys[pos]!);
  // oxlint-disable-next-line effecttsgo/global-date -- 投影使用与调用方写入时相同的本机时钟。
  const occurredAt = new Date().toISOString();
  const projected = (
    slice: readonly Unit[],
    assignments: readonly { id: string; orderKey: string }[],
  ) => {
    const saved = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
    const inputRows = slice.flatMap((unit) =>
      unit.members.map((id) => {
        const row = orderedById.get(id)!;
        const key = saved.get(id);
        return key === undefined
          ? row
          : pinned
            ? { ...row, pinOrderKey: key }
            : { ...row, activeOrderKey: key, activeOrderAt: occurredAt };
      }),
    );
    if (relatedDisplayRows.size > 0) {
      const derivedRows = new Set<OrderRow>();
      for (const unit of slice) {
        if (unit.group === undefined) continue;
        for (const row of relatedDisplayRows.get(unit.group) ?? []) derivedRows.add(row);
      }
      inputRows.push(...derivedRows);
    }
    const ordered = pinned
      ? sortPinnedThreadsByOrderKey(inputRows)
      : sortActiveThreadsByOrderKey(
          inputRows,
          undefined,
          slice.flatMap((unit) =>
            unit.group === undefined ? [] : (contextualRows.get(unit.group) ?? []),
          ),
        );
    return placeMountedRows(
      flatGroupLeadOrder(adjacentGroupMembers(ordered, !pinned), tree),
      parents,
    )
      .map(rowId)
      .filter((id) => unitByMember.has(id));
  };
  const repairRange = (
    start: number,
    end: number,
    goal: () => readonly Unit[],
    probe: boolean,
    keepPromoted = false,
  ) => {
    const lane = units[start]!;
    // 只有边界无可插入的键才扩大范围。菜单用前缀计数判断可写性，无需为同键区间逐行生成写入。
    const left = boundary(start - 1, lane);
    const right = boundary(end + 1, lane);
    let windows = [{ start, end }];
    if (left !== null && keyAt(left) === null) windows = [{ start: tiedStart[left]!, end }];
    else if (left !== null && right !== null && keyAt(left) === keyAt(right)) {
      const prefix = { start: tiedStart[left]!, end };
      const suffix = { start, end: tiedEnd[right]! };
      windows =
        prefix.end - prefix.start <= suffix.end - suffix.start
          ? [prefix, suffix]
          : [suffix, prefix];
    }
    const unavailable = keepPromoted ? blockedKeepingPromoted : blocked;
    for (const window of windows) {
      if (unavailable[window.end + 1] !== unavailable[window.start]) continue;
      const lower = keyAt(boundary(window.start - 1, lane));
      const upper = keyAt(boundary(window.end + 1, lane));
      if (tryBetween(lower, upper) === null) continue;
      if (probe) return [];
      const ordered = [
        ...units.slice(window.start, start),
        ...goal(),
        ...units.slice(end + 1, window.end + 1),
      ];
      let previous = lower;
      return ordered.flatMap((unit) => {
        if (keepPromoted && followsChildPlacement(unit)) return [];
        return unit.members
          .filter((id) => !following.has(id))
          .map((id) => {
            const orderKey = tryBetween(previous, upper)!;
            previous = orderKey;
            return { id, orderKey };
          });
      });
    }
    return null;
  };

  const siblingsByMain = new Map<string, string[]>();
  for (const row of displayed) {
    const main = parents.get(rowId(row));
    if (main === undefined) continue;
    const siblings = siblingsByMain.get(main) ?? [];
    siblings.push(rowId(row));
    siblingsByMain.set(main, siblings);
  }
  const planSibling = (id: string, destination: ThreadMoveDestination) => {
    const siblings = siblingsByMain.get(parents.get(id)!) ?? [];
    if (typeof destination !== "string" && !siblings.includes(destination.targetId ?? ""))
      return null;
    const order = threadOrderAfterMove(siblings, id, destination);
    return (
      order &&
      planMountedReorder({
        siblings,
        order,
        keysById: keys,
        writable: new Set(siblings.filter(canWriteKey)),
      })
    );
  };

  return (id: string, destination: ThreadMoveDestination, probe = false) => {
    if (parents.has(id)) return planSibling(id, destination);
    const unit = unitOf(id);
    if (!unit || !canWriteKey(id) || fixed.has(id)) return planDirect(id, destination, probe);
    const position = unit.position;
    const members = orderedById.get(id)?.group
      ? direct.get(orderedById.get(id)!.group!.id)
      : undefined;
    const index = indexInGroup.get(id);
    const after =
      typeof destination === "string" ? destination === "down" : destination.placement === "after";
    const targetId =
      typeof destination !== "string"
        ? destination.targetId
        : index === undefined
          ? null
          : (members?.[index + (after ? 1 : -1)] ?? null);

    let start = position;
    let end = position;
    let reorder: () => Unit[];
    let siblingTarget: string | null = null;
    const targetScope = targetId === null ? undefined : dropTargetUnit(targetId);
    if (targetId && unitOf(targetId) === unit && members) {
      const first = fixed.has(targetId);
      const target = first ? members[0]! : targetId;
      const insertAfter = !first && after;
      const targetIndex = indexInGroup.get(target);
      // 子会话置顶而主会话没置顶时，主会话只是跟随显示，没有可插入的位置。
      if (
        targetIndex === undefined ||
        index === targetIndex ||
        index === targetIndex + (insertAfter ? 1 : -1)
      )
        return null;
      siblingTarget = target;
      reorder = () => {
        const peers = threadOrderAfterMove(members, id, {
          targetId: target,
          placement: insertAfter ? "after" : "before",
        })!;
        let at = 0;
        const reordered = unit.members.map((row) =>
          fixed.has(row) || following.has(row) ? row : peers[at++]!,
        );
        return [
          {
            ...unit,
            members: placeMountedRows(
              reordered.map((id) => orderedById.get(id)!),
              parents,
            ).map(rowId),
          },
        ];
      };
    } else {
      if (
        typeof destination !== "string" &&
        (destination.section === "settled" || targetScope === unit)
      )
        return planDirect(id, destination, probe);
      let slot: number;
      if (typeof destination === "string") {
        const target = units[position + (after ? 1 : -1)];
        if (!target || !sameLane(unit, target)) return null;
        slot = target.position + (after ? 1 : 0);
      } else {
        if (targetId !== null && !targetScope) return null;
        slot = targetScope ? targetScope.position + (after ? 1 : 0) : after ? units.length : 0;
        if (!pinned)
          slot = unit.group === undefined ? Math.max(slot, firstLoose) : Math.min(slot, firstLoose);
      }
      if (slot <= latestParent[position]! || slot > earliestChild[position]!) return null;
      start = Math.min(position, slot);
      end = Math.max(position, slot - 1);
      if (start === end) return null;
      reorder = () => {
        const ordered = units.slice(start, end + 1);
        ordered.splice(position - start, 1);
        ordered.splice(slot > position ? slot - start - 1 : slot - start, 0, unit);
        return ordered;
      };
    }
    let targetOrder: Unit[] | undefined;
    const goal = () => (targetOrder ??= reorder());
    const dependencyStart = dependencyStarts[start]!;
    const dependencyEnd = dependencyEnds[end]!;
    const touchesDisplayDependency = (position: number) =>
      dependencyStarts[position] !== dependencyEnds[position];
    const left = boundary(start - 1, unit);
    const right = boundary(end + 1, unit);
    const hasDisplayDependency =
      dependencyStart !== dependencyEnd ||
      (left !== null && touchesDisplayDependency(left)) ||
      (right !== null && touchesDisplayDependency(right));
    const affected = units.slice(start, end + 1);
    const checksDisplay =
      hasDisplayDependency ||
      (sortedPins !== null && siblingTarget !== null && unitAnchor(unit) === id) ||
      (followers.length > 0 &&
        units
          .slice(left ?? start, (right ?? end) + 1)
          .some((item) => item.members.length !== item.keyMembers.length));
    const needsProjection =
      checksDisplay ||
      affected.some(
        (block) =>
          (block.group !== undefined && groupsWithImplicitKeys.has(block.group)) ||
          tiedStart[block.position] !== tiedEnd[block.position] ||
          keyAt(block.position) === null,
      );
    if (probe && !checksDisplay && repairRange(start, end, goal, true)) return [];
    const fast = planDirect(id, destination, probe && !needsProjection);
    if (fast && !needsProjection) return fast;
    const check = (candidate: ReturnType<typeof planDirect>) => {
      if (!candidate?.length || candidate.some(({ id }) => !canWriteKey(id))) return null;
      let first = dependencyStart;
      let last = dependencyEnd;
      for (const { id } of candidate) {
        const changed = unitOf(id);
        if (!changed) return null;
        first = Math.min(first, dependencyStarts[changed.position]!);
        last = Math.max(last, dependencyEnds[changed.position]!);
      }
      first = dependencyStarts[boundary(first - 1, unit) ?? first]!;
      last = dependencyEnds[boundary(last + 1, unit) ?? last]!;
      const wanted = [
        ...units.slice(first, start),
        ...goal(),
        ...units.slice(end + 1, last + 1),
      ].flatMap((item) => item.members);
      const actual = projected(units.slice(first, last + 1), candidate);
      return wanted.every((id, index) => actual[index] === id) ? candidate : null;
    };
    const valid = check(fast);
    if (valid) return valid;

    if (siblingTarget) {
      const siblingOrder = goal()[0]!.members.filter((id) => !fixed.has(id) && !following.has(id));
      const placeSibling = (member: string) => {
        const at = siblingOrder.indexOf(member);
        const previous = siblingOrder[at - 1];
        const next = siblingOrder[at + 1] ?? null;
        const usual = check(bounded([member], previous ?? edge(start - 1, unit), next));
        if (usual || previous !== undefined || dependencyStart === start) return usual;
        return check(bounded([member], edge(dependencyStart - 1, unit), next));
      };
      const local = placeSibling(id) ?? placeSibling(siblingTarget);
      if (local) return local;
    } else if (end === start + 1) {
      // 交换两块时，优先尝试只改要提前的块的占位会话。
      const front = unitAnchor(units[end]);
      const back = unitAnchor(units[start]);
      if (front !== null) {
        const local = check(bounded([front], edge(start - 1, unit), back));
        if (local) return local;
      }
    }
    if (sortedPins !== null && siblingTarget === null) {
      const desired = goal();
      const moved = desired.indexOf(unit);
      const positionAnchor = unitAnchor(unit);
      const anchor =
        positionAnchor !== null && keys.get(positionAnchor) === null && !canWriteKey(positionAnchor)
          ? id
          : positionAnchor;
      if (anchor !== null && moved >= 0) {
        const previous = desired[moved - 1];
        const next = desired[moved + 1];
        const lower = previous ? placement[previous.position]! : edge(start - 1, unit);
        const boundary = next ? placement[next.position]! : edge(end + 1, unit);
        const heir = unitAnchor(unit, anchor);
        const upper =
          heir !== null &&
          storedKey(orderedById.get(heir)!, input.section) !== null &&
          (boundary === null || compareMembers(heir, boundary) < 0)
            ? heir
            : boundary;
        const local = check(bounded([anchor], lower, upper));
        if (local) return local;
        if (dependencyStart < start) {
          const promoted = check(bounded([anchor], edge(dependencyStart - 1, unit), upper));
          if (promoted) return promoted;
        }
        const successor = next ?? units[end + 1];
        if (
          lower !== null &&
          upper !== null &&
          successor &&
          keys.get(lower) === keys.get(upper) &&
          dependencyStarts[successor.position] === dependencyStarts[unit.position]
        ) {
          const afterTie = check(bounded([anchor], lower, unitAnchor(successor, upper)));
          if (afterTie) return afterTie;
        }
      }
    }
    if (!checksDisplay) return repairRange(start, end, goal, probe);
    const repaired = check(repairRange(start, end, goal, false));
    if (repaired) return repaired;
    const expanded = () => [
      ...units.slice(dependencyStart, start),
      ...goal(),
      ...units.slice(end + 1, dependencyEnd + 1),
    ];
    const enlarged =
      start === dependencyStart && end === dependencyEnd
        ? null
        : check(repairRange(dependencyStart, dependencyEnd, expanded, false));
    return (
      enlarged ??
      (sortedPins !== null && hasDisplayDependency
        ? check(repairRange(dependencyStart, dependencyEnd, expanded, false, true))
        : null)
    );
  };
}

export function createThreadMovePlanner(input: ThreadMovePlanInput) {
  const groupLeadPlanner = createGroupLeadMovePlanner(input);
  if (groupLeadPlanner) {
    return (id: string, direction: ThreadMoveDestination) => {
      const mounts = input.mountedTo;
      const main =
        typeof direction === "string" || direction.targetId === null || mounts?.has(id)
          ? undefined
          : mounts?.get(direction.targetId);
      // 落在别人的子会话上，等于落在整个挂载块后面。
      return groupLeadPlanner(
        id,
        typeof direction === "string" || main === undefined
          ? direction
          : { ...direction, targetId: main, placement: "after" },
      );
    };
  }
  const orderedIds = input.ordered.map(rowId);
  // Hidden rows keep their stored key: only stored keys can collide with a write.
  const keysById = new Map([
    ...(input.allThreads ?? input.ordered).map(
      (row) => [rowId(row), storedKey(row, input.section)] as const,
    ),
    ...[...sortKeys(input.ordered, input.section, input.allThreads)].map(
      ([row, key]) => [rowId(row), key] as const,
    ),
  ]);
  const writableIds = new Set(
    (input.allThreads ?? input.ordered)
      .filter((row) => input.reorderableEnvironmentIds.has(row.environmentId))
      .map(rowId),
  );
  return (movedId: string, direction: ThreadMoveDestination) => {
    if (!writableIds.has(movedId)) return null;
    const step = resolveStep(input.ordered, movedId, direction);
    if (step === null) return null;
    const nextIds = threadOrderAfterMove(orderedIds, step.movedId, step.destination);
    if (nextIds === null) return null;
    const assignments = planPinnedReorder({
      orderedIds: nextIds,
      keysById,
      movedId: step.movedId,
      // oxlint-disable-next-line effecttsgo/global-date -- Use the wall clock at drop time, as the web sidebar does.
      topKey: input.section === "active" ? activeOrderKeyAt(Date.now()) : null,
    });
    return assignments === null ||
      assignments.length === 0 ||
      assignments.some((assignment) => !writableIds.has(assignment.id))
      ? null
      : assignments;
  };
}

export interface ThreadMoveAvailability {
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

/** Compute per section; per-card planner probes make minute ticks quadratic. */
export function computeThreadMoveAvailability(
  input: ThreadMovePlanInput & { readonly pendingOrder?: PendingThreadOrder | null },
): Map<string, ThreadMoveAvailability> {
  const result = new Map<string, ThreadMoveAvailability>();
  if (input.pendingOrder != null) return result;
  const rows = input.ordered;
  const groupLeadPlanner = createGroupLeadMovePlanner(input);
  if (groupLeadPlanner) {
    for (const row of rows) {
      const id = rowId(row);
      result.set(id, {
        canMoveUp: groupLeadPlanner(id, "up", true) !== null,
        canMoveDown: groupLeadPlanner(id, "down", true) !== null,
      });
    }
    return result;
  }
  if (rows.length < 2) {
    for (const row of rows) result.set(rowId(row), { canMoveUp: false, canMoveDown: false });
    return result;
  }
  const orderedIds: string[] = [];
  const indexById = new Map<string, number>();
  for (const row of rows) {
    const id = rowId(row);
    indexById.set(id, orderedIds.length);
    orderedIds.push(id);
  }
  const keysById = new Map<string, string | null>();
  const writableIds = new Set<string>();
  for (const row of input.allThreads ?? input.ordered) {
    const id = rowId(row);
    keysById.set(id, storedKey(row, input.section));
    if (input.reorderableEnvironmentIds.has(row.environmentId)) writableIds.add(id);
  }
  for (const [row, key] of sortKeys(rows, input.section, input.allThreads)) {
    keysById.set(rowId(row), key);
  }
  const reservedKeys = new Set<string>();
  keysById.forEach((key, id) => {
    if (key != null && !indexById.has(id)) reservedKeys.add(key);
  });
  const midpoints = new Map<string, string | null>();
  const fastPathKey = (beforeKey: string | null, afterKey: string | null): string | null => {
    const memoKey = `${beforeKey ?? ""}\u0000${afterKey ?? ""}`;
    const cached = midpoints.get(memoKey);
    if (cached !== undefined) return cached;
    let key = pinOrderKeyBetween(beforeKey, afterKey);
    while (key !== null && reservedKeys.has(key)) key = pinOrderKeyBetween(key, afterKey);
    midpoints.set(memoKey, key);
    return key;
  };
  const spreadKeys = generateSpreadPinOrderKeys(orderedIds.length + reservedKeys.size)
    .filter((key) => !reservedKeys.has(key))
    .slice(0, orderedIds.length);
  const currentKeys = orderedIds.map((id) => keysById.get(id) ?? null);
  const writableRow = orderedIds.map((id) => writableIds.has(id));
  let baselineWrites = 0;
  let baselineUnwritableWrites = 0;
  for (let position = 0; position < orderedIds.length; position += 1) {
    if (currentKeys[position] === spreadKeys[position]) continue;
    baselineWrites += 1;
    if (!writableRow[position]) baselineUnwritableWrites += 1;
  }
  const rewriteViable = (from: number, to: number): boolean => {
    let writes = baselineWrites;
    let unwritableWrites = baselineUnwritableWrites;
    for (let position = Math.min(from, to); position <= Math.max(from, to); position += 1) {
      const source = position === to ? from : position + (from < to ? 1 : -1);
      if (currentKeys[position] !== spreadKeys[position]) {
        writes -= 1;
        if (!writableRow[position]) unwritableWrites -= 1;
      }
      if (currentKeys[source] !== spreadKeys[position]) {
        writes += 1;
        if (!writableRow[source]) unwritableWrites += 1;
      }
    }
    return writes > 0 && unwritableWrites === 0;
  };
  for (const row of rows) {
    const movedId = rowId(row);
    const denied = { canMoveUp: false, canMoveDown: false };
    if (!writableIds.has(movedId)) {
      result.set(movedId, denied);
      continue;
    }
    const index = indexById.get(movedId);
    if (index === undefined) {
      result.set(movedId, denied);
      continue;
    }
    const available = (direction: "up" | "down"): boolean => {
      const step = resolveStep(rows, movedId, direction, index);
      if (!step) return false;
      const from = indexById.get(step.movedId)!;
      const to =
        typeof step.destination === "string"
          ? from + (step.destination === "up" ? -1 : 1)
          : indexById.get(step.destination.targetId!)!;
      const before = to < from ? to - 1 : to;
      const after = to < from ? to : to + 1;
      const beforeKey = currentKeys[before] ?? null;
      const afterKey = currentKeys[after] ?? null;
      if (
        (before < 0 || beforeKey !== null) &&
        (after >= rows.length || afterKey !== null) &&
        fastPathKey(beforeKey, afterKey) !== null
      ) {
        return writableRow[from]!;
      }
      return rewriteViable(from, to);
    };
    result.set(movedId, {
      canMoveUp: available("up"),
      canMoveDown: available("down"),
    });
  }
  return result;
}

// Adjacent pins on screen can have another group's stored key between them.
function orderPinsAfterMove<T extends OrderRow>(
  pins: readonly T[],
  keys: ReadonlyMap<string, string>,
) {
  return sortPinnedThreadsByOrderKey(
    pins.map((thread) => {
      const pinOrderKey = keys.get(rowId(thread));
      return pinOrderKey === undefined ? thread : { ...thread, pinOrderKey };
    }),
  );
}

export function threadArrangementPreviewTops(input: {
  readonly sections: {
    readonly links?: ResearchLinks<EnvironmentThreadShell>;
    readonly arrangeablePinned: readonly EnvironmentThreadShell[];
    readonly followers: readonly EnvironmentThreadShell[];
    readonly active: readonly EnvironmentThreadShell[];
  };
  readonly threads: readonly EnvironmentThreadShell[];
  readonly source: EnvironmentThreadShell;
  readonly section: "pinned" | "active" | "settled";
  readonly keys: ReadonlyMap<string, string>;
  readonly now: string;
  readonly boringSidebarEnabled: boolean;
  readonly workingShelfEnabled: boolean;
  readonly returnedAt: (thread: EnvironmentThreadShell) => number | undefined;
  readonly headerHeight: number;
  readonly rowHeight: number;
}) {
  const { sections, source, section, keys, headerHeight, rowHeight } = input;
  const groupId = source.group?.id;
  if (
    section !== "pinned" &&
    !sections.links?.size &&
    !sections.arrangeablePinned.some(
      (pin) =>
        pin === source ||
        (section === "active" && groupId !== undefined && pin.group?.id === groupId),
    )
  )
    return undefined;

  const pins = sections.arrangeablePinned.filter((thread) => thread !== source);
  const reorderingPins = section === "pinned" && pins.length !== sections.arrangeablePinned.length;
  const active = reorderingPins ? [] : sections.active.filter((thread) => thread !== source);
  active.push(...sections.followers);
  if (section === "pinned") pins.push({ ...source, pinnedAt: source.pinnedAt ?? input.now });
  else if (section === "active") active.push({ ...source, pinnedAt: null, pinOrderKey: null });

  const ordered =
    section === "pinned" ? orderPinsAfterMove(pins, keys) : sortPinnedThreadsByOrderKey(pins);
  const placed = [...ordered];
  const tree = threadGroupTree(input.threads);
  placePinnedGroups(placed, active, tree);
  const followers = sortPinnedThreadsByOrderKey(placed).filter((thread) => thread.pinnedAt == null);
  const mounted = (rows: readonly EnvironmentThreadShell[]) =>
    sections.links?.size ? researchMountOrder(rows, sections.links).ordered : rows;
  const pinned = mounted(
    flatGroupLeadOrder(adjacentGroupMembers([...ordered, ...followers]), tree),
  );
  const tops = new Map(pinned.map((thread, i) => [rowId(thread), headerHeight + i * rowHeight]));
  if (reorderingPins) return tops;

  const activeTop = headerHeight + pinned.length * rowHeight;
  tops.set("active", activeTop);
  let sorted: readonly EnvironmentThreadShell[] = active;
  if (section !== "pinned") {
    const remaining = active.map((thread) => {
      const activeOrderKey = keys.get(rowId(thread));
      return activeOrderKey === undefined
        ? thread
        : { ...thread, activeOrderKey, activeOrderAt: input.now };
    });
    // A settled origin still anchors its group, but settling clears its saved move and reopen time.
    const context =
      section === "settled" && source.activeOrderKey != null
        ? input.threads.map((thread) =>
            thread === source
              ? { ...thread, activeOrderKey: null, activeOrderAt: null, unsettledAt: null }
              : thread,
          )
        : input.threads;
    sorted = input.boringSidebarEnabled
      ? sortWorkingThreadsBySend(remaining)
      : input.workingShelfEnabled
        ? sortInboxThreadsByReturn(remaining, input.returnedAt, context)
        : flatGroupLeadOrder(
            adjacentGroupMembers(sortActiveThreadsByOrderKey(remaining, undefined, context), true),
            tree,
          );
  }
  mounted(sorted).forEach((thread, i) =>
    tops.set(rowId(thread), activeTop + headerHeight + i * rowHeight),
  );
  return tops;
}

export function createPendingThreadOrder(input: {
  readonly mountedTo?: ReadonlyMap<string, string>;
  readonly section: PendingThreadOrder["section"];
  readonly ordered: readonly OrderRow[];
  readonly movedId: string;
  readonly direction: ThreadMoveDestination;
  readonly assignments: readonly { readonly id: string; readonly orderKey: string }[];
  readonly allThreads?: readonly OrderRow[];
  readonly occurredAt?: string;
}): PendingThreadOrder {
  const assignments = new Map(input.assignments.map(({ id, orderKey }) => [id, orderKey]));
  const step = resolveStep(input.ordered, input.movedId, input.direction);
  const orderedIds =
    input.section === "pinned"
      ? orderPinsAfterMove(input.ordered, assignments).map(rowId)
      : input.mountedTo?.size || input.ordered.some(isThreadGroupLead)
        ? sortActiveThreadsByOrderKey(
            input.ordered.map((row) => {
              const activeOrderKey = assignments.get(rowId(row));
              return activeOrderKey === undefined
                ? row
                : {
                    ...row,
                    activeOrderKey,
                    activeOrderAt: input.occurredAt ?? row.activeOrderAt ?? null,
                  };
            }),
            undefined,
            input.allThreads,
          ).map(rowId)
        : step && threadOrderAfterMove(input.ordered.map(rowId), step.movedId, step.destination);
  if (!orderedIds) throw new Error("Cannot begin an invalid thread move");
  return {
    section: input.section,
    orderedIds,
    // Grouped rows' sort keys move when another member saves, so the hold tracks saved keys.
    before: new Map(input.ordered.map((row) => [rowId(row), savedOrder(row, input.section)])),
    assignments,
    confirmed: new Set(),
    commandsComplete: false,
  };
}

/** Receipts and shell updates arrive independently. Only our own key writes
 * may pass through the hold; membership and other arrangement changes win. */
export function reconcilePendingThreadOrder(
  pending: PendingThreadOrder,
  ordered: readonly OrderRow[],
): PendingThreadOrder | null {
  if (ordered.length !== pending.before.size) return null;
  const confirmed = new Set(pending.confirmed);
  for (const row of ordered) {
    const id = rowId(row);
    const before = pending.before.get(id);
    const current = savedOrder(row, pending.section);
    if (
      before === undefined ||
      current.anchor !== before.anchor ||
      current.group !== before.group ||
      current.lead !== before.lead
    )
      return null;
    const assigned = pending.assignments.get(id);
    if (assigned !== undefined && current.key === assigned) confirmed.add(id);
    else if (current.key !== before.key || confirmed.has(id)) return null;
  }
  if (pending.commandsComplete && confirmed.size === pending.assignments.size) return null;
  return confirmed.size === pending.confirmed.size ? pending : { ...pending, confirmed };
}

export function applyPendingThreadOrder<T extends OrderRow>(
  rows: readonly T[],
  section: PendingThreadOrder["section"],
  pending: PendingThreadOrder | null | undefined,
): T[] {
  if (pending == null || pending.section !== section) return [...rows];
  const rank = new Map(pending.orderedIds.map((id, index) => [id, index]));
  return [...rows].sort(
    (left, right) => (rank.get(rowId(left)) ?? Infinity) - (rank.get(rowId(right)) ?? Infinity),
  );
}

export function threadDropLifecycle(
  thread: EnvironmentThreadShell,
  section: "pinned" | "active",
  now: string,
) {
  if (section === "pinned") return { pin: true, unpin: false, unsettle: false, unsnooze: false };
  return {
    pin: false,
    unpin: thread.pinnedAt != null,
    unsettle: thread.settledOverride === "settled",
    unsnooze: effectiveSnoozed(thread, { now }),
  };
}

export type ThreadDragSection = "pinned" | "active" | "snoozed" | "settled";

export function threadDragAction(
  source: ThreadDragSection,
  destination: ThreadDragSection,
  resolve: M = mSource,
) {
  if (destination === "snoozed") return null;
  if (destination === "settled")
    return source === "settled" ? null : resolve(msg({ context: "verb, thread action" })`Settle`);
  if (source === destination) return resolve(msg({ context: "verb, thread action" })`Reorder`);
  if (destination === "pinned") return resolve(msg({ context: "verb, thread action" })`Pin`);
  if (source === "pinned") return resolve(msg({ context: "verb, thread action" })`Unpin`);
  if (source === "settled") return resolve(msg({ context: "verb, thread action" })`Unsettle`);
  return resolve(msg({ context: "verb, thread action" })`Unsnooze`);
}
