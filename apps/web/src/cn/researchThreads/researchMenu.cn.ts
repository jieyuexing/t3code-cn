import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  researchChildren,
  hasResearchParent,
  researchLinks,
  researchTagsOf,
} from "@t3tools/client-runtime/state/research-threads";
import { type ContextMenuItem } from "@t3tools/contracts/ipc";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

import type { ResearchCopy } from "./copy.cn";

export type ResearchMenuId =
  | "research"
  | "research:view"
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

/** 挂靠在菜单第一层，紧挨在子菜单上方；主会话的子菜单能新建、关联和汇总，子会话的能回到主会话和解关联。 */
export function researchMenuItems(
  thread: EnvironmentThreadShell,
  /** 关联按全部会话判断，隐藏的只是不提示。 */
  threads: readonly EnvironmentThreadShell[],
  visible: readonly EnvironmentThreadShell[],
  copy: ResearchCopy,
): ResearchMenuItems {
  if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) return [];
  const links = researchLinks(threads);
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const main = links.get(key);
  const mainShown = visible.some(
    ({ environmentId, id }) => environmentId === main?.environmentId && id === main.id,
  );
  const submenu = (children: ResearchMenuItems) => ({
    id: "research" as const,
    label: copy.menu,
    icon: "list-tree",
    children,
  });
  const hasSavedLink = researchTagsOf(thread).length > 0;
  const unlink = { id: "research:unlink" as const, label: copy.unlink };
  // 直接打开的隐藏会话不能当主会话，只留解除关联。
  if (
    !visible.some(
      ({ environmentId, id }) => environmentId === thread.environmentId && id === thread.id,
    )
  ) {
    return hasSavedLink ? [submenu([unlink])] : [];
  }
  const view = { id: "research:view" as const, label: copy.view };
  const attach = { id: "research:attach" as const, label: copy.attach, icon: "list-tree" };
  if (!main && hasResearchParent(links, key)) return [submenu([view, unlink])];
  if (main) {
    return [
      attach,
      submenu(
        mainShown
          ? [
              view,
              { id: "research:open-main", label: copy.openMain },
              { ...unlink, separatorBefore: true },
            ]
          : [view, unlink],
      ),
    ];
  }
  const hasChildren = researchChildren(visible, links, thread).length > 0;
  return [
    ...(hasChildren ? [] : [attach]),
    submenu([
      view,
      { id: "research:inherit", label: copy.createInherit, disabled: thread.latestRun === null },
      { id: "research:brief", label: copy.createBrief, disabled: thread.latestRun === null },
      { id: "research:blank", label: copy.createBlank },
      { id: "research:add", label: copy.addExisting, separatorBefore: true },
      ...(hasChildren ? [{ id: "research:summary" as const, label: copy.summarize }] : []),
      ...(hasSavedLink ? [unlink] : []),
    ]),
  ];
}
