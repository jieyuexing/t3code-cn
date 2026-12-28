import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { ChevronRightIcon, MessageSquareIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent, SyntheticEvent } from "react";

import { resolveThreadLastVisitedAt } from "~/components/Sidebar.logic";
import {
  RelativeTimeLabel,
  resolveSidebarThreadStatus,
  TopStatusIcon,
} from "~/components/sidebar/SidebarThreadRow";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { textDirection } from "~/textDirection";
import { useUiStateStore } from "~/uiStateStore";

import { useResearchCopy } from "./copy.cn";
import { useResearchCollapsed } from "./researchCollapse.cn";

type Thread = EnvironmentThreadShell;

const refOf = (thread: Thread) => scopeThreadRef(thread.environmentId, thread.id);

// 主会话的行负责拖动和接收文件，子会话区域里的操作不能算到主会话头上。
const stop = (event: SyntheticEvent) => event.stopPropagation();
const isolated = {
  onPointerDown: stop,
  onDragEnter: stop,
  onDragOver: stop,
  onDrop: stop,
};

function useThreadStatus() {
  const gt = useGT();
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  return (thread: Thread) =>
    resolveSidebarThreadStatus(
      thread,
      resolveThreadLastVisitedAt(thread.lastVisitedAt, visits[scopedThreadKey(refOf(thread))]),
      null,
      gt,
    ).topStatus;
}

// 收起时只露一个状态：要人处理的排最前。
const URGENCY = ["input", "action", "approval", "request", "failed", "working", "waiting", "done"];
const urgencyOf = (icon: string) => {
  const at = URGENCY.indexOf(icon);
  return at < 0 ? URGENCY.length : at;
};

function useUrgentStatus(threads: readonly Thread[]) {
  const statusOf = useThreadStatus();
  return threads
    .flatMap((thread) => statusOf(thread) ?? [])
    .toSorted((left, right) => urgencyOf(left.icon) - urgencyOf(right.icon))[0];
}

/** 主会话行上的左右键收起、展开子会话，要在捕获阶段抢在侧栏的方向键导航前面。 */
export function researchRowArrowKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.target !== event.currentTarget) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const wanted = event.key === "ArrowLeft" ? "true" : event.key === "ArrowRight" ? "false" : null;
  const toggle = event.currentTarget.querySelector<HTMLButtonElement>("[data-research-toggle]");
  if (wanted === null || toggle?.getAttribute("aria-expanded") !== wanted) return;
  event.preventDefault();
  toggle.click();
}

// 系统默认的双击间隔。
const DOUBLE_CLICK_MS = 500;

/**
 * 列表滚到底时收起，内容变短会把箭头顶离指针，双击的第二下落到别的控件上。
 * 同一串连击里箭头以外的按下和点击拦掉，下一次独立的按下或点击即摘除。
 * `pointerdown` 不带连击次数，箭头已被顶走、又紧接着按在原处，才算第二下，免得拖走滑到指针下的会话。
 */
function swallowRestOfClickStreak(toggle: HTMLElement, first: globalThis.MouseEvent) {
  const done = new AbortController();
  window.addEventListener(
    "pointerdown",
    (event) => {
      const { clientX: x, clientY: y } = first;
      if (toggle.contains(document.elementFromPoint(x, y))) return;
      if (event.timeStamp - first.timeStamp > DOUBLE_CLICK_MS) return;
      if (Math.hypot(event.clientX - x, event.clientY - y) <= 8) event.stopPropagation();
    },
    { capture: true, signal: done.signal },
  );
  const swallow = (event: globalThis.MouseEvent) => {
    if (event.detail < 2) return done.abort();
    if (event.target instanceof Node && toggle.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  for (const type of ["mousedown", "click", "dblclick"] as const) {
    window.addEventListener(type, swallow, { capture: true, signal: done.signal });
  }
}

interface ToggleRow {
  readonly variant: "card" | "slim" | "folder" | "folder-multiline" | "outline";
  readonly tree: object | undefined;
  readonly dragInGroup: boolean | null | undefined;
  readonly titleWraps: boolean;
}

// 箭头在标题那一行最前面。分组和文件夹行放进缩进留白，卡片和单行占排版。
function togglePlacement(row: ToggleRow) {
  // 可换两行时对齐第一行；分组行的单行标题是居中的，上移 1px 取两种情况的中间。
  if (row.variant === "card") return cn("-my-0.5 -me-0.5", row.titleWraps && "self-start");
  if (row.variant === "slim" || row.dragInGroup === false) return "-me-1.5";
  // 绝对定位但只给左右位置，上下仍跟着标题那一行。
  return cn("absolute", row.tree ? "start-4" : "start-2.5", row.titleWraps && "-mt-px self-start");
}

/** 主会话行标题前的收起箭头。大小固定，按下到松开的整次手势都归它。 */
export function ResearchToggle(props: {
  readonly main: Thread;
  readonly threads: readonly Thread[];
  readonly row: ToggleRow;
}) {
  const { main, threads } = props;
  const copy = useResearchCopy();
  const [collapsed, toggle] = useResearchCollapsed(scopedThreadKey(refOf(main)));
  const urgent = useUrgentStatus(collapsed ? threads : []);
  return (
    <button
      type="button"
      data-research-toggle
      aria-expanded={!collapsed}
      aria-label={
        collapsed
          ? copy.rowsCollapsed(main.title, threads.length, urgent?.label ?? null)
          : copy.rowsOf(main.title)
      }
      onPointerDown={(event) => {
        // 不拖动、不划选；捕获指针后，移开再松开也不会点到行上。
        event.stopPropagation();
        if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onClick={(event) => {
        event.stopPropagation();
        // 捕获指针后在箭头外松开仍会收到 click；键盘触发的 detail 为 0。
        const at = document.elementFromPoint(event.clientX, event.clientY);
        if (event.detail > 0 && !event.currentTarget.contains(at)) return;
        if (event.detail === 1) swallowRestOfClickStreak(event.currentTarget, event.nativeEvent);
        toggle();
      }}
      onDoubleClick={stop}
      className={cn(
        "inline-flex h-6 w-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        togglePlacement(props.row),
      )}
    >
      <ChevronRightIcon
        aria-hidden
        className={cn("size-3", collapsed ? "rtl:-scale-x-100" : "rotate-90")}
      />
    </button>
  );
}

/** 收起时排在主会话状态左边的条数和最要紧状态。只给眼睛看，读屏读箭头的名称。 */
export function ResearchSummary(props: {
  readonly main: Thread;
  readonly threads: readonly Thread[];
  readonly className?: string | undefined;
  /** 卡片行尾：有按钮时悬停和聚焦让位；菜单或跳转提示出现时直接收起。 */
  readonly card?: { readonly hasControls: boolean; readonly hidden: boolean } | undefined;
}) {
  const { card } = props;
  const [collapsed] = useResearchCollapsed(scopedThreadKey(refOf(props.main)));
  const urgent = useUrgentStatus(collapsed ? props.threads : []);
  if (!collapsed) return null;
  return (
    <span
      aria-hidden
      data-research-summary
      // 行里放不下时它最先缩掉。
      className={cn(
        "flex min-w-0 shrink-[1000] overflow-hidden",
        card && "ms-auto",
        card?.hasControls &&
          "group-any-hover/sidebar-row:hidden group-has-[[data-status-slot]_:focus-visible]/sidebar-row:hidden",
        card?.hidden && "hidden",
        props.className,
      )}
    >
      <span className="ms-1.5 inline-flex shrink-0 items-center gap-0.5 text-2xs text-sidebar-muted-foreground tabular-nums">
        {props.threads.length}
        {urgent ? (
          <TopStatusIcon icon={urgent.icon} className={cn("size-3", urgent.className)} />
        ) : null}
      </span>
    </span>
  );
}

export function ResearchThreadRows(props: {
  readonly main: Thread;
  readonly threads: readonly Thread[];
  /** 缩进；分组里的主会话要让子会话比组线再缩一层。 */
  readonly indentClassName?: string | undefined;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
    fromSearch?: boolean,
  ) => void;
}) {
  const { main, threads, onOpen, onContextMenu } = props;
  const copy = useResearchCopy();
  const statusOf = useThreadStatus();
  const target = useThreadRouteTarget();
  const mainRef = refOf(main);
  const mainKey = scopedThreadKey(mainRef);
  const [collapsed] = useResearchCollapsed(mainKey);
  const openKey = target?.kind === "server" ? scopedThreadKey(target.threadRef) : null;
  // 收起后仍留着正在看的那条，和原生分组一致。
  const shown = collapsed
    ? threads.filter((thread) => scopedThreadKey(refOf(thread)) === openKey)
    : threads;
  if (shown.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={copy.rowsOf(main.title)}
      data-testid="research-threads"
      className={cn(
        "flex flex-col gap-px border-s border-sidebar-border ps-1.5 pb-1",
        props.indentClassName ?? "ms-4.5",
      )}
      {...isolated}
    >
      {shown.map((thread) => {
        const ref = refOf(thread);
        const key = scopedThreadKey(ref);
        const status = statusOf(thread);
        const open = (event: MouseEvent) => {
          // 和侧聊一样，按住 ⌘/Ctrl 在主会话旁边打开，两条线对照着看。
          if (event.metaKey || event.ctrlKey) {
            useRightPanelStore.getState().openThread(mainRef, thread.id);
            onOpen(mainRef);
          } else onOpen(ref);
        };
        return (
          <button
            key={key}
            type="button"
            data-sidebar-row={key}
            data-sidebar-parent={mainKey}
            data-testid="research-thread-row"
            aria-current={key === openKey ? "page" : undefined}
            aria-label={status ? `${thread.title}, ${status.label}` : thread.title}
            onClick={open}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onContextMenu(
                ref,
                { x: event.clientX, y: event.clientY },
                contextMenuSourceOf(event),
                true,
              );
            }}
            className={cn(
              "flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              key === openKey
                ? "bg-sidebar-row-active text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              thread.settledOverride === "settled" && key !== openKey && "opacity-60",
            )}
          >
            {status ? (
              <TopStatusIcon icon={status.icon} className={status.className} />
            ) : (
              <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 opacity-50" />
            )}
            <span className="min-w-0 flex-1 truncate" dir={textDirection(thread.title)}>
              {thread.title}
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground/55 tabular-nums">
              <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
            </span>
          </button>
        );
      })}
    </div>
  );
}
