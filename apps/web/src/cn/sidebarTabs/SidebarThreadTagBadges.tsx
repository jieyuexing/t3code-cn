import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { useServerAutoTagTitleRules } from "./autoTagRulesStore.cn";
import { majorTagTone } from "./majorTagTone.cn";
import {
  getEffectiveThreadTags,
  majorTagRank,
  resolveMajorTags,
  type ThreadTagSource,
} from "./threadTags.logic";

const MAX_VISIBLE_TAGS = 4;

/** Whether the row has tags to show, so it can reserve the second line they sit on. */
export function useThreadHasTags(
  thread: ThreadTagSource,
  projectTitle: string | null | undefined,
): boolean {
  const serverAutoTagRules = useServerAutoTagTitleRules();
  return getEffectiveThreadTags(thread, projectTitle, serverAutoTagRules).length > 0;
}

/** The row's tags as a line of their own under the title, for rows with no meta line to share. */
export function SidebarThreadTagLine(props: {
  readonly thread: ThreadTagSource;
  readonly projectTitle?: string | null | undefined;
}) {
  return (
    <div className="mt-0.5 flex min-h-4 min-w-0 items-center overflow-x-clip">
      <SidebarThreadTagBadges thread={props.thread} projectTitle={props.projectTitle} />
    </div>
  );
}

export function SidebarThreadTagBadges(props: {
  readonly thread: ThreadTagSource;
  readonly projectTitle?: string | null | undefined;
}) {
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const majorTags = resolveMajorTags(serverAutoTagRules);
  const tags = getEffectiveThreadTags(props.thread, props.projectTitle, serverAutoTagRules);
  if (tags.length === 0) return null;
  const visible = tags.slice(0, MAX_VISIBLE_TAGS);
  const overflow = tags.length - visible.length;
  const allTagsTitle = tags.map((item) => `#${item.tag}`).join(" ");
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
