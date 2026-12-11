import type { PreviewThread } from "@t3tools/client-runtime/thread-row-preview-threads";
import {
  CN_SIDEBAR_ROW_ITEM_IDS,
  type CnSidebarRowItemId,
  type SidebarRowItemId,
  type SidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { CalendarDaysIcon, TagIcon } from "lucide-react";
import { msg } from "gt-react";

// fork 两项行内元素在面板里的名称与图标（网页自有，手机端不出现这两项）。
const LABELS: Record<CnSidebarRowItemId, string> = {
  activeDate: msg("Activity date"),
  tags: msg("Tags"),
};

export const CN_ROW_ITEM_ICONS = { activeDate: CalendarDaysIcon, tags: TagIcon } as const;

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

const SAMPLE_TAGS: ReadonlyArray<ReadonlyArray<string>> = [["bugfix"], [], ["docs", "release"]];

/** Upstream's sample threads carry no tags, so moving Tags would not change the preview. */
export function withPreviewTags(samples: ReadonlyArray<PreviewThread>): PreviewThread[] {
  return samples.map((sample, index) => {
    const tags = SAMPLE_TAGS[index % SAMPLE_TAGS.length] ?? [];
    return tags.length === 0 ? sample : { ...sample, thread: { ...sample.thread, tags } };
  });
}
