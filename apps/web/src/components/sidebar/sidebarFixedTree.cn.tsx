// fork：固定目录（用户 12-28）。会话按分组待在原位，组员缩进，竖线从组箭头往下连到最后一行。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { cn } from "~/lib/utils";

import type { SidebarGroupOutline } from "./sidebarGroupOutlines.cn";

/** 组员行的缩进和项目图标。只有下面四个对象，memo 过的行才能保持相等。 */
export interface SidebarTreeRow {
  /** 组名前有自定义图标，标题要跟着组名右移。 */
  readonly iconedGroup: boolean;
  /** 整个组跨项目，行首保留项目图标。 */
  readonly projectIcon: boolean;
}

const TREE_ROWS = [false, true].map((iconedGroup) =>
  [false, true].map((projectIcon): SidebarTreeRow => ({ iconedGroup, projectIcon })),
);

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
  const projectIcon = keys.some((key) => key !== keys[0]);
  return TREE_ROWS[outline.group.icon ? 1 : 0]![projectIcon ? 1 : 0]!;
}

/** 组员行里的缩进：标题停在组名右侧 6px，主会话的研究线再缩一层。 */
export const treeRowPaddingClassName = (tree: SidebarTreeRow) =>
  tree.iconedGroup ? "ps-14" : "ps-8";
export const treeResearchIndentClassName = (tree: SidebarTreeRow) =>
  tree.iconedGroup ? "ms-12" : "ms-6";

/** 会话行的行框连同列表的 1px 间隙一起占住：content-visibility 会裁掉伸出行框的竖线。 */
export const TREE_ROW_CLASS_NAME = "-mt-px pt-px";

/**
 * 每层一条，对准那一层组头的箭头中心（`ps-1.5` 加半个 `size-3`，再按层缩进 3）。
 * 组头没有裁剪，自己往上伸过间隙。
 */
export function SidebarTreeLines(props: { readonly levels: number; readonly heading?: boolean }) {
  return Array.from({ length: props.levels }, (_, level) => (
    <span
      key={level}
      aria-hidden
      data-sidebar-tree-line
      className={cn(
        "pointer-events-none absolute bottom-0 border-s border-sidebar-border",
        props.heading ? "-top-px" : "top-0",
      )}
      style={{ insetInlineStart: `calc(var(--spacing) * ${3 * level + 3} - 0.5px)` }}
    />
  ));
}
