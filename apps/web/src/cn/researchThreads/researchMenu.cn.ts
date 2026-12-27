import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { researchChildren, researchLinks } from "@t3tools/client-runtime/state/research-threads";
import { type ContextMenuItem } from "@t3tools/contracts/ipc";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

import type { ResearchCopy } from "./copy.cn";

export type ResearchMenuId =
  | "research"
  | "research:inherit"
  | "research:brief"
  | "research:blank"
  | "research:add"
  | "research:attach"
  | "research:summary"
  | "research:open-main"
  | "research:unlink";

export type ResearchMenuItems = ReadonlyArray<ContextMenuItem<ResearchMenuId>>;

export const isResearchAction = (action: string): action is ResearchMenuId =>
  action.startsWith("research:");

/** 主会话的菜单能新建、关联和汇总；研究线的菜单只有回到主会话和换、解关联。 */
export function researchMenuItems(
  thread: EnvironmentThreadShell,
  /** 关联按全部会话判断，隐藏的只是不提示。 */
  threads: readonly EnvironmentThreadShell[],
  visible: readonly EnvironmentThreadShell[],
  copy: ResearchCopy,
): ResearchMenuItems {
  if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) return [];
  const links = researchLinks(threads);
  const main = links.get(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
  const mainShown = visible.some(
    ({ environmentId, id }) => environmentId === main?.environmentId && id === main.id,
  );
  // 直接打开的隐藏会话不能当主会话，只留解除关联。
  if (
    !visible.some(
      ({ environmentId, id }) => environmentId === thread.environmentId && id === thread.id,
    )
  ) {
    const unlink = [{ id: "research:unlink" as const, label: copy.unlink }];
    return main ? [{ id: "research", label: copy.menu, icon: "list-tree", children: unlink }] : [];
  }
  const hasChildren = researchChildren(visible, links, thread).length > 0;
  const children: ResearchMenuItems = main
    ? [
        ...(mainShown ? [{ id: "research:open-main" as const, label: copy.openMain }] : []),
        { id: "research:attach", label: copy.attach },
        { id: "research:unlink", label: copy.unlink, separatorBefore: true },
      ]
    : [
        {
          id: "research:inherit",
          label: copy.createInherit,
          disabled: thread.latestRun === null,
        },
        { id: "research:brief", label: copy.createBrief, disabled: thread.latestRun === null },
        { id: "research:blank", label: copy.createBlank },
        { id: "research:add", label: copy.addExisting, separatorBefore: true },
        ...(hasChildren
          ? [{ id: "research:summary" as const, label: copy.summarize }]
          : [{ id: "research:attach" as const, label: copy.attach }]),
      ];
  return [{ id: "research", label: copy.menu, icon: "list-tree", children }];
}
