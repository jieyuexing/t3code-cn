import {
  CN_SIDEBAR_ROW_ITEM_IDS,
  type CnSidebarRowItemId,
  type SidebarRowItemId,
  type SidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { CalendarDaysIcon } from "lucide-react";
import { msg } from "gt-react";

// fork 自有行内元素在面板里的名称与图标（网页自有，手机端不出现）。
const LABELS: Record<CnSidebarRowItemId, string> = {
  activeDate: msg("Activity date"),
};

export const CN_ROW_ITEM_ICONS = { activeDate: CalendarDaysIcon } as const;

function isCnRowItem(id: SidebarRowItemId): id is CnSidebarRowItemId {
  return (CN_SIDEBAR_ROW_ITEM_IDS as ReadonlyArray<string>).includes(id);
}

export function cnRowItemLabel(id: SidebarRowItemId): string | null {
  return isCnRowItem(id) ? LABELS[id] : null;
}

/** The fork items a row shows, from whichever line holds them; hidden ones are left out. */
export function visibleCnRowTokens(layout: SidebarRowLayout) {
  return (["top", "middle", "bottom"] as const).flatMap((line) =>
    layout[line].filter((token) => isCnRowItem(token.id)),
  );
}
