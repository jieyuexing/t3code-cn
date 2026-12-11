import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { useServerAutoTagTitleRules } from "./autoTagRulesStore.cn";
import {
  getEffectiveThreadTags,
  isIsolatedWorkTag,
  resolveIsolatedWorkTag,
  type ThreadTagSource,
} from "./threadTags.logic";

export function SidebarThreadTagBadges(props: {
  readonly thread: ThreadTagSource;
  readonly projectTitle?: string | null | undefined;
  /** Caps the badges' share of a line whose title would otherwise shrink to its minimum. */
  readonly className?: string | undefined;
}) {
  const serverAutoTagRules = useServerAutoTagTitleRules();
  const isolatedWorkTag = resolveIsolatedWorkTag(serverAutoTagRules);
  const tags = getEffectiveThreadTags(props.thread, props.projectTitle, serverAutoTagRules);
  if (tags.length === 0) return null;
  const visible = tags.slice(0, 2);
  const overflow = tags.length - visible.length;
  const allTagsTitle = tags.map((item) => `#${item.tag}`).join(" ");
  return (
    <SharedTooltipTrigger
      label={allTagsTitle}
      render={
        <span
          data-sidebar-thread-tags
          aria-label={allTagsTitle}
          className={cn(
            "inline-flex min-w-0 shrink-[10] items-center gap-1 overflow-hidden",
            props.className,
          )}
        />
      }
    >
      {visible.map(({ tag }) => (
        <span
          key={tag}
          className={cn(
            "inline-flex h-4 min-w-0 max-w-18 shrink items-center truncate rounded-sm px-1 text-3xs leading-none",
            isIsolatedWorkTag(tag, isolatedWorkTag)
              ? "bg-primary/10 text-primary"
              : "bg-sidebar-row-hover text-sidebar-muted-foreground",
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
