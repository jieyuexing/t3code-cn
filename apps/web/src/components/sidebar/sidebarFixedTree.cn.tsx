// fork：固定目录（用户 12-28）。会话按分组待在原位，组员缩进，竖线从组箭头往下连到最后一行。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { cn } from "~/lib/utils";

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
/** 主会话的研究线再缩一层。 */
export const TREE_RESEARCH_INDENT_CLASS_NAME = "ms-6";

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
