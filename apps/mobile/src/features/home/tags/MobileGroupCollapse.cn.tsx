import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import * as SecureStore from "expo-secure-store";
import { appAtomRegistry } from "../../../state/atom-registry";
import type { ThreadListV2ListItem } from "../../threads/threadListV2";

const STORAGE_KEY = "t3code.cn.mobile-collapsed-groups";
const MAX_COLLAPSED_GROUPS = 200;
const NO_IDS: ReadonlyArray<string> = [];

const collapsedGroupIdsAtom = Atom.make<ReadonlyArray<string>>(NO_IDS).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-cn:collapsed-groups"),
);

void SecureStore.getItemAsync(STORAGE_KEY)
  .then((raw) => {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed) && appAtomRegistry.get(collapsedGroupIdsAtom).length === 0) {
      const ids = parsed.filter((id): id is string => typeof id === "string");
      appAtomRegistry.set(collapsedGroupIdsAtom, ids);
    }
  })
  .catch(() => {});

function toggleGroupCollapsed(groupId: string) {
  const current = appAtomRegistry.get(collapsedGroupIdsAtom);
  const next = current.includes(groupId)
    ? current.filter((id) => id !== groupId)
    : [...current, groupId].slice(-MAX_COLLAPSED_GROUPS);
  appAtomRegistry.set(collapsedGroupIdsAtom, next);
  void SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
}

/** 收起的分组只留标题行（各分区第一条成员），其余成员行从列表里去掉。 */
export function useCollapsedGroupListItems(
  items: ReadonlyArray<ThreadListV2ListItem>,
): ReadonlyArray<ThreadListV2ListItem> {
  const collapsed = useAtomValue(collapsedGroupIdsAtom);
  if (collapsed.length === 0) return items;
  return items.filter((entry) => {
    if (entry.type !== "v2-thread") return true;
    const groupId = entry.item.thread.group?.id;
    if (!groupId || !entry.item.outline || entry.item.outline.heading) return true;
    return !collapsed.includes(groupId);
  });
}

const HIDDEN_STYLE = { display: "none" } as const;

/** 分组标题行用：点标题收起/展开，收起时隐藏标题下的会话内容。 */
export function useMobileGroupFold(
  groupId: string | undefined,
  heading: string | null | undefined,
) {
  const collapsedIds = useAtomValue(collapsedGroupIdsAtom);
  if (!groupId || !heading) return { prefix: "", onPress: undefined, contentStyle: undefined };
  const collapsed = collapsedIds.includes(groupId);
  return {
    prefix: collapsed ? "▸ " : "▾ ",
    onPress: () => toggleGroupCollapsed(groupId),
    contentStyle: collapsed ? HIDDEN_STYLE : undefined,
  };
}
