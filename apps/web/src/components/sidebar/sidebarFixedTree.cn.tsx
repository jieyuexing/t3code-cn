// fork：固定目录（用户 12-28）。会话按分组待在原位，组员缩进，竖线从组箭头往下连到最后一行。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  researchLinks,
  researchMountLines,
  type MountLine,
} from "@t3tools/client-runtime/state/research-threads";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { AlarmClockIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import type { SidebarListItem } from "../Sidebar.logic";
import type { SidebarGroupOutline } from "./sidebarGroupOutlines.cn";

/** 组员行要不要画项目图标。只有下面两个对象，memo 过的行才能保持相等。 */
export interface SidebarTreeRow {
  /** 整个组跨项目，行首保留项目图标。 */
  readonly projectIcon: boolean;
}

const PLAIN_ROW: SidebarTreeRow = { projectIcon: false };
const PROJECT_ICON_ROW: SidebarTreeRow = { projectIcon: true };

const physicalKey = (ref: Pick<EnvironmentThreadShell, "environmentId" | "projectId">) =>
  `${ref.environmentId}:${ref.projectId}`;

/** 同一个项目在几台机器上的检出算同一个项目。 */
export function logicalProjectKeys(
  groups: ReadonlyArray<{
    readonly projectKey: string;
    readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
  }>,
): ReadonlyMap<string, string> {
  return new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => [physicalKey(ref), group.projectKey] as const),
    ),
  );
}

export function sidebarTreeRow(
  outline: SidebarGroupOutline,
  projectKeys: ReadonlyMap<string, string>,
): SidebarTreeRow {
  const keys = outline.root.members.map(
    (thread) => projectKeys.get(physicalKey(thread)) ?? physicalKey(thread),
  );
  return keys.some((key) => key !== keys[0]) ? PROJECT_ICON_ROW : PLAIN_ROW;
}

/** 组员标题停在没有图标的组名右侧 6px。组头有图标时不再右移，各组的组员左边缘保持一致。 */
export const TREE_ROW_PADDING_CLASS_NAME = "ps-8";

/**
 * 组员行按角色分三档：组主 30px、手动挂载的子会话 22px、普通组员 26px。高度是下限，
 * 标题换两行或有第二行内容时照样长高。`center` 是标题行中线，挂载线的直角落在这里。
 */
export const TREE_ROW_SIZES = {
  lead: {
    row: "min-h-[1.875rem]",
    title: "my-px text-[1rem]/6 font-normal",
    slot: "h-[1.875rem]",
    center: "0.9375rem",
    intrinsic: "[contain-intrinsic-size:auto_1.875rem]",
    stackedIntrinsic: "[contain-intrinsic-size:auto_3.25rem]",
  },
  child: {
    row: "min-h-[1.375rem]",
    title: "my-px text-[0.8125rem]/[1.125rem] font-normal",
    slot: "h-[1.375rem]",
    center: "0.6875rem",
    intrinsic: "[contain-intrinsic-size:auto_1.375rem]",
    stackedIntrinsic: "[contain-intrinsic-size:auto_2.75rem]",
  },
  member: {
    row: "min-h-[1.625rem]",
    title: "my-px text-sm",
    slot: "h-[1.625rem]",
    center: "0.8125rem",
    intrinsic: "[contain-intrinsic-size:auto_1.625rem]",
    stackedIntrinsic: "[contain-intrinsic-size:auto_3rem]",
  },
} as const;

/** 挂在上一行主会话下的子会话，标题比组员再靠右 9px。 */
export const TREE_MOUNTED_PADDING_CLASS_NAME = "ps-[2.5625rem]";

/**
 * 一行和手动挂载线的关系：共享判定给出的三种位置，`indent` 是拖动中暂不画线、
 * 只保留缩进的子会话。
 */
export type SidebarMountLine = MountLine | "indent";

export function sidebarResearchMounts(
  threads: readonly EnvironmentThreadShell[],
  items: ReadonlyArray<SidebarListItem>,
  threadsByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  hasProjectFolders: boolean,
) {
  const mainByChild = researchLinks(threads);
  // Active 在项目文件夹内的绘制顺序与列表投影不同。
  const lineItems = hasProjectFolders
    ? items.filter((item) => item.kind === "marker" || item.section !== "active")
    : items;
  return { mainByChild, lines: sidebarMountLines(lineItems, threadsByKey, mainByChild) };
}

/** 主会话那行下面最后一条收拢的子会话。从 DOM 读：拖动起手若捕获列表行，React Compiler 不再缓存整个列表。 */
export function lastMountedRow(main: Element): Element | null {
  if (main.hasAttribute("data-mounted")) return null;
  let last: Element | null = null;
  for (
    let row = main.nextElementSibling;
    row?.hasAttribute("data-mounted");
    row = row.nextElementSibling
  ) {
    last = row;
  }
  return last;
}

export function sidebarResearchMountLine(
  line: SidebarMountLine | undefined,
  threadKey: string,
  draggingThreadKey: string | null,
) {
  if (draggingThreadKey === null) return line;
  // 拖动期间只保留未拖行的子会话缩进。
  return draggingThreadKey !== threadKey && line !== undefined && line !== "start"
    ? "indent"
    : undefined;
}

/** 列表行交给共享判定；组头、分区头、收起的行、未分组和「工作中」的行隔断连线。 */
function sidebarMountLines(
  items: ReadonlyArray<SidebarListItem>,
  threadsByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  mainByChild: ReadonlyMap<string, EnvironmentThreadShell>,
): ReadonlyMap<string, SidebarMountLine> | null {
  if (mainByChild.size === 0) return null;
  const rows = items.map((item) => {
    if (item.kind !== "thread" || item.hidden || !item.group || item.section === "working") {
      return null;
    }
    const thread = threadsByKey.get(item.key);
    if (!thread) return null;
    const { key, section } = item;
    return { key, section, thread, mountedUnder: mainByChild.get(key) };
  });
  return new Map(Array.from(researchMountLines(rows), ([row, line]) => [row.key, line]));
}

export function SidebarTreeThreadState(props: {
  readonly defaultLayout: boolean;
  readonly mounted: boolean;
  readonly renaming: boolean;
  readonly pending: ReactNode;
  readonly wake: ReactNode;
  readonly status: { readonly className: string; readonly icon: ReactNode } | null;
  readonly time: ReactNode;
}) {
  return (
    <>
      {props.pending ? (
        <span className="shrink-0 text-xs text-secondary-label">{props.pending}</span>
      ) : props.wake ? (
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 text-xs text-info-foreground tabular-nums",
            props.defaultLayout && "@max-[12rem]/tree-row:hidden",
          )}
        >
          <AlarmClockIcon aria-hidden className="size-3" />
          {props.wake}
        </span>
      ) : null}
      {props.status ? (
        <span
          data-sidebar-row-status
          className={cn(
            "inline-flex shrink-0 items-center",
            "@max-[14rem]/tree-row:absolute",
            props.mounted
              ? "@max-[14rem]/tree-row:left-[1.0625rem]"
              : "@max-[14rem]/tree-row:left-4.5",
            // 改名框占到缩进边上时让开。
            props.renaming && "@max-[14rem]/tree-row:invisible",
            props.status.className,
          )}
        >
          {props.status.icon}
        </span>
      ) : null}
      {props.time ? (
        <span
          className={cn(
            "contents tabular-nums text-secondary-label",
            props.defaultLayout &&
              (props.status ? "@max-[14rem]/tree-row:hidden" : "@max-[12rem]/tree-row:hidden"),
          )}
        >
          {props.time}
        </span>
      ) : null}
    </>
  );
}

export function sidebarTreeControlsClassName(
  showControls: boolean,
  jumpHint: string | null | undefined,
  renaming: boolean,
) {
  return cn(
    "-mr-2",
    showControls
      ? "w-12 @max-[14rem]/tree-row:-ms-1 @max-[14rem]/tree-row:-me-2.5 @max-[14rem]/tree-row:w-10"
      : !jumpHint && "hidden",
    // 改名框两侧各外扩 4px，不能再压进去。
    renaming && "@max-[14rem]/tree-row:ms-0",
  );
}

/** 1px 直角挂载线，竖线落在普通组员标题的左边缘上。 */
export function SidebarMountLines(props: {
  readonly line: SidebarMountLine;
  readonly depth: number;
  readonly center: string;
}) {
  if (props.line === "indent") return null;
  const insetInlineStart = `calc(var(--spacing) * ${3 * props.depth + 8})`;
  const color = "pointer-events-none absolute border-sidebar-foreground/25";
  if (props.line === "start") {
    return (
      <span
        aria-hidden
        data-sidebar-mount-line="start"
        className={cn(color, "bottom-0 h-[0.3125rem] border-s")}
        style={{ insetInlineStart }}
      />
    );
  }
  return (
    <>
      <span
        aria-hidden
        data-sidebar-mount-line={props.line}
        className={cn(color, "top-0 border-s", props.line === "through" && "bottom-0")}
        style={{
          insetInlineStart,
          height: props.line === "end" ? props.center : undefined,
        }}
      />
      <span
        aria-hidden
        data-sidebar-mount-elbow
        className={cn(color, "w-1.5 border-t")}
        style={{ insetInlineStart, top: `calc(${props.center} - 1px)` }}
      />
    </>
  );
}

/** 一行画几条竖线：外层组收起时，只有当前打开的会话还留着，组头列到收起的那一层为止。 */
export function sidebarTreeLevels(
  outline: SidebarGroupOutline,
  byId: ReadonlyMap<string, SidebarGroupOutline>,
) {
  const closed = outline.within.findIndex(
    (groupId) => byId.get(`group:${outline.section}:${groupId}`)?.collapsed,
  );
  return (closed < 0 ? outline.within.length : closed) + 1;
}

/**
 * 会话行的行框连同下方的 1px 列表间隙一起占住：content-visibility 会裁掉伸出行框的竖线。
 * 拖动时 `createSidebarSortingStrategy` 的 `treeRows` 要扣掉同样的 1px。
 */
export const TREE_ROW_CLASS_NAME = "-mb-px pb-px";

/**
 * 每层一条，对准那一层组头的箭头中心（`ps-1.5` 加半个 `size-3`，再按层缩进 3）。
 * 组头没有裁剪，自己往下伸过间隙。
 */
export function SidebarTreeLines(props: { readonly levels: number; readonly heading?: boolean }) {
  return Array.from({ length: props.levels }, (_, level) => (
    <span
      key={level}
      aria-hidden
      data-sidebar-tree-line
      className={cn(
        "pointer-events-none absolute top-0 border-s border-sidebar-border",
        props.heading ? "-bottom-px" : "bottom-0",
      )}
      style={{ insetInlineStart: `calc(var(--spacing) * ${3 * level + 3} - 0.5px)` }}
    />
  ));
}
