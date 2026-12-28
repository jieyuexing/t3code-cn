import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";

// fork 对侧栏列表的定制，在「侧边栏线程行」面板的「列表与分组」里逐项开关。默认全开，等于开关出现前的行为。
// 存关掉的 id（缺省为空），以后新加的选项对已有用户也默认开；只存本机网页端，手机端不读，保持现状。
export const SIDEBAR_LIST_OPTIONS = [
  {
    id: "fixedTree",
    label: msg("Fixed directory"),
    description: msg(
      "Threads keep their place and group when their status changes, and group rows are indented along a line. There is no Working section, including the one in Settings › General.",
    ),
  },
  {
    id: "ungroupedFirst",
    label: msg("Ungrouped threads above groups"),
    description: msg(
      "Pinned, active, and Working list ungrouped threads first, then each group. Off, they mix by order.",
    ),
  },
  {
    id: "groupsJoinWorking",
    label: msg("Groups move into Working together"),
    description: msg(
      "No effect while Fixed directory is on. When a thread in a group moves into Working, the whole group moves with it under a small group caption, and returns when none of them is running. Off, groups stay in place while their threads run.",
    ),
  },
  {
    id: "workingSoloRow",
    label: msg("Compact rows in Working"),
    description: msg(
      "No effect while Fixed directory is on. Ungrouped threads in Working use one-line rows like group members. Off, they use full cards.",
    ),
  },
  {
    id: "folderStatusOrder",
    label: msg("Simple sidebar: sort folders by status"),
    description: msg(
      "No effect while Fixed directory is on. Needs-you and failed threads first, running threads last; then newest date first.",
    ),
  },
  {
    id: "folderWorkingShelf",
    label: msg("Simple sidebar: show Working"),
    description: msg(
      "No effect while Fixed directory is on. Running threads move to the Working section in the simple sidebar too.",
    ),
  },
  {
    id: "folderStatusIconOnly",
    label: msg("Simple sidebar: status as icon only"),
    description: msg(
      "Done, Waiting, and Woke show as an icon in simple sidebar folders, leaving the title more room. Off, the word shows too.",
    ),
  },
  {
    id: "searchByDate",
    label: msg("Search results newest date first"),
    description: msg(
      "Titles starting with MMDD_ sort by that date, others by their activity date.",
    ),
  },
  {
    id: "tagFilterBar",
    label: msg("Tag filter bar"),
    description: msg(
      "Show the tag chips above the thread list; unselected chips show a dot for their most urgent thread status. Off, the list is not filtered by tags.",
    ),
  },
] as const;

export type SidebarListOptionId = (typeof SIDEBAR_LIST_OPTIONS)[number]["id"];

const OffOptions = Schema.Array(Schema.Literals(SIDEBAR_LIST_OPTIONS.map((option) => option.id)));
const NONE_OFF: typeof OffOptions.Type = [];
const STORAGE_KEY = "t3code.cn.sidebarListOptionsOff";

export function useSidebarListOptionsOff() {
  return useLocalStorage(STORAGE_KEY, NONE_OFF, OffOptions);
}

/** One option as a boolean, so render loops and memoized rows get a primitive. */
export function useSidebarListOption(id: SidebarListOptionId): boolean {
  return !useSidebarListOptionsOff()[0].includes(id);
}

export function toggledOff(
  off: ReadonlyArray<SidebarListOptionId>,
  id: SidebarListOptionId,
  on: boolean,
): SidebarListOptionId[] {
  const others = off.filter((candidate) => candidate !== id);
  return on ? others : [...others, id];
}

/** The options turned off as one string, for code that memoizes on its inputs. */
export function useSidebarListOptionsOffKey(): string {
  return useSidebarListOptionsOff()[0].join();
}

export function listOptionOn(offKey: string, id: SidebarListOptionId): boolean {
  return !offKey.split(",").includes(id);
}
