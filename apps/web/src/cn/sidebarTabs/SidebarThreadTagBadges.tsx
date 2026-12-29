import { activeDateLabel } from "@t3tools/client-runtime/active-date-cn";
import type { ReactNode } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { useServerAutoTagTitleRules } from "./autoTagRulesStore.cn";
import { majorTagTone } from "./majorTagTone.cn";
import {
  ETECH_TAG,
  getEffectiveThreadTags,
  isSameThreadTag,
  majorTagRank,
  resolveMajorTags,
  type ThreadTagSource,
} from "./threadTags.logic";

const MAX_VISIBLE_TAGS = 4;

type TaggedThread = ThreadTagSource & {
  readonly createdAt: string;
  readonly latestUserAuthoredMessageAt?: string | null | undefined;
};

/**
 * The row items 「活动日期」 and 「标签」, placed by the sidebar row layout like any other item.
 * Null when the thread has nothing for one, so its line can fold. `tagLabel` lists every tag.
 */
export function useCnRowItemNodes(
  thread: TaggedThread,
  projectTitle: string | null | undefined,
): {
  readonly activeDate: ReactNode;
  readonly tags: ReactNode;
  readonly tagLabel: string | null;
} {
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const effective = getEffectiveThreadTags(thread, projectTitle, serverAutoTagRules);
  const hasTags = effective.length > 0;
  return {
    activeDate: activeDateLabel(thread) === null ? null : <ActiveDateChip thread={thread} />,
    tags: hasTags ? <ThreadTags thread={thread} projectTitle={projectTitle} /> : null,
    tagLabel: hasTags ? formatTagLabel(effective) : null,
  };
}

const formatTagLabel = (tags: ReadonlyArray<{ readonly tag: string }>) =>
  tags.map((item) => `#${item.tag}`).join(" ");

/**
 * 单行紧凑行里的标签：只画一枚，公司标记优先，其余记个数，全部在提示里。
 * 行面（`tree-row` 容器）不足 16rem 时个数只留在提示里。
 */
export function SidebarThreadTagCapsule(props: {
  readonly thread: TaggedThread;
  readonly projectTitle?: string | null | undefined;
  readonly className?: string;
}) {
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const tags = getEffectiveThreadTags(props.thread, props.projectTitle, serverAutoTagRules);
  const shown = tags.find(({ tag }) => isSameThreadTag(tag, ETECH_TAG)) ?? tags[0];
  if (shown === undefined) return null;
  // 公司标记不能被截掉。
  const company = isSameThreadTag(shown.tag, ETECH_TAG);
  const label = formatTagLabel(tags);
  const tone = majorTagTone(majorTagRank(shown.tag, resolveMajorTags(serverAutoTagRules)));
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <span
          data-sidebar-thread-tags
          aria-label={label}
          className={cn(
            "inline-flex h-4 min-w-0 shrink-0 items-center gap-0.5 rounded-sm px-1 text-3xs leading-none",
            "@max-[14rem]/tree-row:px-0.5",
            tone?.badge ?? "bg-sidebar-row-hover text-sidebar-muted-foreground",
            props.className,
            company ? "max-w-none" : "@max-[14rem]/tree-row:max-w-10",
          )}
        />
      }
    >
      <span className="min-w-0 truncate">#{shown.tag}</span>
      {tags.length > 1 ? (
        <span className="shrink-0 tabular-nums @max-[16rem]/tree-row:hidden">
          +{tags.length - 1}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}

/** The date and tags as a line of their own under the title, for rows with no meta line to share. */
export function SidebarThreadTagLine(props: { readonly children: ReactNode }) {
  return (
    <div className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1 overflow-x-clip">
      {props.children}
    </div>
  );
}

/** The day the thread was last pushed forward, shown ahead of the tags and weaker than they are. */
function ActiveDateChip(props: { readonly thread: TaggedThread }) {
  const label = activeDateLabel(props.thread);
  if (label === null) return null;
  return (
    <span
      data-sidebar-thread-active-date
      className="inline-flex h-4 shrink-0 items-center px-0.5 text-3xs leading-none text-sidebar-muted-foreground/70 tabular-nums"
    >
      {label}
    </span>
  );
}

function ThreadTags(props: {
  readonly thread: TaggedThread;
  readonly projectTitle?: string | null | undefined;
}) {
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const majorTags = resolveMajorTags(serverAutoTagRules);
  const tags = getEffectiveThreadTags(props.thread, props.projectTitle, serverAutoTagRules);
  if (tags.length === 0) return null;
  const visible = tags.slice(0, MAX_VISIBLE_TAGS);
  const overflow = tags.length - visible.length;
  const allTagsTitle = formatTagLabel(tags);
  return (
    <SharedTooltipTrigger
      label={allTagsTitle}
      render={
        <span
          data-sidebar-thread-tags
          aria-label={allTagsTitle}
          className="inline-flex min-w-0 items-center gap-1 overflow-hidden"
        />
      }
    >
      {visible.map(({ tag }) => (
        <span
          key={tag}
          className={cn(
            "inline-flex h-4 min-w-0 shrink items-center truncate rounded-sm px-1 text-3xs leading-none",
            majorTagTone(majorTagRank(tag, majorTags))?.badge ??
              "bg-sidebar-row-hover text-sidebar-muted-foreground",
          )}
        >
          #{tag}
        </span>
      ))}
      {overflow > 0 ? (
        <span className="inline-flex h-4 min-w-0 shrink items-center truncate rounded-sm bg-sidebar-row-hover px-1 text-3xs leading-none text-sidebar-muted-foreground tabular-nums">
          +{overflow}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}
