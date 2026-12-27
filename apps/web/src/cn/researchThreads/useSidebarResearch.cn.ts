import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  createResearchNester,
  isInProjectScope,
  researchLinkProblem,
  researchLinks,
} from "@t3tools/client-runtime/state/research-threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRef, useState } from "react";

import { endThreadContextDrag, moveThreadContextDrag } from "~/components/chat/threadContextDrag";
import { useStableCallback } from "~/hooks/useStableCallback";
import { readThreadShell, readThreadShells } from "~/state/entities";

import { useResearchActions } from "./useResearchActions.cn";

type Thread = EnvironmentThreadShell;
type Point = { readonly x: number; readonly y: number };

/** 横移这么远算“挂到下面”，和大纲工具缩进一致；平时上下拖仍是排序。 */
const LINK_OFFSET = 56;
const UNLINK_OFFSET = 32;
const EDGE_ROOM = 24;

function createSidebarNester() {
  const nest = createResearchNester<Thread>();
  return (input: Omit<Parameters<typeof nest>[0], "links" | "now"> & { all: readonly Thread[] }) =>
    nest({ ...input, links: researchLinks(input.all), now: new Date().toISOString() });
}

/** 搜索和菜单按最终的项目范围找研究线；打开范围外的会话时范围会临时放宽，所以在这里才筛。 */
export const nestedInProjectScope = (
  threads: readonly Thread[],
  scopedProjectKeys: ReadonlySet<string> | null,
) =>
  scopedProjectKeys === null || threads.length === 0
    ? threads
    : threads.filter((thread) => isInProjectScope(thread, scopedProjectKeys));

/** 把研究线折进主会话的行，并让打开的研究线算作主会话那一行。 */
export function useResearchNesting(input: {
  readonly threads: readonly Thread[];
  readonly filteredThreads: readonly Thread[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly routeRowThreadKey: string | null;
  readonly findRouteRevealThread: (key: string) => Thread | undefined;
}) {
  const [nest] = useState(createSidebarNester);
  const nesting = nest({
    all: input.threads,
    threads: input.filteredThreads,
    delegatedUnderParent: input.delegatedUnderParent,
    scopedProjectKeys: input.scopedProjectKeys,
  });
  const { routeRowThreadKey, filteredThreads } = input;
  const keyOf = (thread: Thread) =>
    scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const routeMainKey =
    routeRowThreadKey === null
      ? undefined
      : [...nesting.childrenByMain].find(([, children]) =>
          children.some((child) => keyOf(child) === routeRowThreadKey),
        )?.[0];
  return {
    ...nesting,
    routeRowThreadKey: routeMainKey ?? routeRowThreadKey,
    findRouteRevealThread: (key: string) =>
      key === routeMainKey
        ? filteredThreads.find((thread) => keyOf(thread) === key)
        : input.findRouteRevealThread(key),
  };
}

/** 侧栏拖动里“挂到主会话下”的那一段。回调只读 ref，拖动传感器才不会每次重建。 */
export function useResearchDrag(listRef: { readonly current: HTMLElement | null }) {
  const actions = useResearchActions();
  const [linking, setLinking] = useState(false);
  const drag = useRef<{
    startX: number;
    linking: boolean;
    row: HTMLElement | null;
    children: readonly Thread[];
  } | null>(null);

  /** 按下的位置才是起点：快速横甩时，第一次移动可能已经走出很远。 */
  const start = useStableCallback((event: Event | null) => {
    drag.current =
      event instanceof PointerEvent
        ? { startX: event.clientX, linking: false, row: null, children: [] }
        : null;
  });
  const highlight = (row: HTMLElement | null) => {
    if (!drag.current || drag.current.row === row) return;
    drag.current.row?.removeAttribute("data-research-over");
    row?.setAttribute("data-research-over", "");
    drag.current.row = row;
  };
  const leave = () => {
    if (!drag.current?.linking) return;
    highlight(null);
    drag.current.linking = false;
    setLinking(false);
  };
  const intends = (x: number, startX: number, active: boolean) => {
    const bounds = listRef.current?.getBoundingClientRect();
    if (!bounds) return false;
    // 从行尾抓起时右边没有余地，改为向左移。
    const right = bounds.right - startX >= LINK_OFFSET + EDGE_ROOM;
    return (right ? x - startX : startX - x) >= (active ? UNLINK_OFFSET : LINK_OFFSET);
  };

  /** 坐标下能接收这些会话的主会话。 */
  const targetAt = (point: Point, children: readonly Thread[]) => {
    const row = document
      .elementsFromPoint(point.x, point.y)
      .map((element) => element.closest<HTMLElement>("[data-thread-item]"))
      .find((item) => item && listRef.current?.contains(item));
    const mainRef = row && parseScopedThreadKey(row.dataset.threadItem ?? "");
    const main = mainRef ? readThreadShell(mainRef) : null;
    if (!row || !main || children.length === 0) return null;
    const links = researchLinks(readThreadShells());
    return children.every((child) => researchLinkProblem(links, child, main) === null)
      ? { row, main }
      : null;
  };

  /** 返回 true 时由挂靠接管这次移动，排序停住。`point` 为 null 表示这个位置另有去处。 */
  const move = useStableCallback(
    (point: Point | null, key: string | null, refs: () => readonly ScopedThreadRef[]) => {
      const state = drag.current;
      if (point === null || key === null || state === null) {
        leave();
        return false;
      }
      if (!intends(point.x, state.startX, state.linking)) {
        if (state.linking) endThreadContextDrag();
        leave();
        return false;
      }
      if (!state.linking) {
        const dragged = refs();
        // 拖的是分组标题时，成员里没有这个 key。
        if (!dragged.some((ref) => scopedThreadKey(ref) === key)) return false;
        state.children = dragged.flatMap((ref) => readThreadShell(ref) ?? []);
        state.linking = true;
        setLinking(true);
      }
      const target = targetAt(point, state.children);
      highlight(target?.row ?? null);
      moveThreadContextDrag(point, {
        title: target ? actions.copy.dragHint(target.main.title) : (state.children[0]?.title ?? ""),
        count: state.children.length,
      });
      return true;
    },
  );
  /** 返回 true 时这次放下归挂靠处理，不再排序。目标以松手的位置为准，不用上次悬停的行。 */
  const drop = useStableCallback((point: Point) => {
    const state = drag.current;
    if (!state?.linking) return false;
    const target = intends(point.x, state.startX, true) ? targetAt(point, state.children) : null;
    if (target) void actions.link(state.children, target.main);
    return true;
  });
  const end = useStableCallback(() => {
    leave();
    drag.current = null;
  });
  return { linking, start, move, drop, end };
}
