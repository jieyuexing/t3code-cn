import { activeDateLabel } from "@t3tools/client-runtime/active-date-cn";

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

type TaggedThread = ThreadTagSource & {
  readonly createdAt: string;
  readonly latestUserAuthoredMessageAt?: string | null | undefined;
};

/** Whether the row has a date or tags to show, so it can reserve the second line they sit on. */
export function useThreadHasTags(
  thread: TaggedThread,
  projectTitle: string | null | undefined,
): boolean {
  const serverAutoTagRules = useServerAutoTagTitleRules();
  return (
    activeDateLabel(thread) !== null ||
    getEffectiveThreadTags(thread, projectTitle, serverAutoTagRules).length > 0
  );
}

/** The row's tags as a line of their own under the title, for rows with no meta line to share. */
export function SidebarThreadTagLine(props: {
  readonly thread: TaggedThread;
  readonly projectTitle?: string | null | undefined;
}) {
  return (
    <div className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1 overflow-x-clip">
      <SidebarThreadTagBadges thread={props.thread} projectTitle={props.projectTitle} />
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

export function SidebarThreadTagBadges(props: {
  readonly thread: TaggedThread;
  readonly projectTitle?: string | null | undefined;
}) {
  return (
    <>
      <ActiveDateChip thread={props.thread} />
      <ThreadTags thread={props.thread} projectTitle={props.projectTitle} />
    </>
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
