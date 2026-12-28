import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { ChevronRightIcon, MessageSquareIcon } from "lucide-react";
import type { MouseEvent, SyntheticEvent } from "react";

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
import { openResearchDialog } from "./researchDialog.cn";

type Thread = EnvironmentThreadShell;

const refOf = (thread: Thread) => scopeThreadRef(thread.environmentId, thread.id);

// 主会话的行负责拖动和接收文件，研究线区域里的操作不能算到主会话头上。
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

export function ResearchThreadRows(props: {
  readonly main: Thread;
  readonly threads: readonly Thread[];
  /** 缩进；分组里的主会话要让研究线比组线再缩一层。 */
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
  const [collapsed, toggle] = useResearchCollapsed(mainKey);
  const openKey = target?.kind === "server" ? scopedThreadKey(target.threadRef) : null;
  const headingKey = `research:${mainKey}`;
  // 收起后仍留着正在看的那条，和原生分组一致。
  const shown = collapsed
    ? threads.filter((thread) => scopedThreadKey(refOf(thread)) === openKey)
    : threads;
  const urgent = threads
    .flatMap((thread) => statusOf(thread) ?? [])
    .toSorted((left, right) => URGENCY.indexOf(left.icon) - URGENCY.indexOf(right.icon))[0];

  return (
    <div
      role="group"
      aria-label={copy.rowsOf(main.title)}
      data-testid="research-threads"
      className={cn(
        "flex flex-col gap-px border-s border-sidebar-border ps-1.5 pb-1",
        props.indentClassName ?? "ms-4",
      )}
      {...isolated}
    >
      <div className="flex h-6 items-center gap-1 text-2xs text-sidebar-muted-foreground/75">
        <button
          type="button"
          data-sidebar-row={headingKey}
          data-sidebar-parent={mainKey}
          aria-expanded={!collapsed}
          onClick={toggle}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1 outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3 shrink-0 rtl:-scale-x-100", !collapsed && "rotate-90")}
          />
          <span className="truncate">{copy.rowsLabel(threads.length)}</span>
          {collapsed && urgent ? (
            <span className={cn("inline-flex items-center gap-1", urgent.className)}>
              <TopStatusIcon icon={urgent.icon} className="size-3" />
              {urgent.label}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          data-sidebar-action-for={headingKey}
          aria-label={copy.summarize}
          onClick={() => openResearchDialog({ kind: "summary", threadRef: mainRef })}
          className="h-full shrink-0 cursor-pointer rounded-md px-1.5 outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {copy.summarizeShort}
        </button>
      </div>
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
            data-sidebar-parent={headingKey}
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
