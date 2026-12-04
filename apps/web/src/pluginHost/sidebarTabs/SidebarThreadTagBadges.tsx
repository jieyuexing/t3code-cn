import { getUserThreadTags } from "./threadTags.logic";

export function SidebarThreadTagBadges(props: {
  readonly thread: Parameters<typeof getUserThreadTags>[0];
}) {
  const tags = getUserThreadTags(props.thread);
  if (tags.length === 0) return null;
  const visible = tags.slice(0, 2);
  const overflow = tags.length - visible.length;
  return (
    <span
      data-sidebar-thread-tags
      className="pointer-events-none inline-flex shrink-0 items-center gap-1"
    >
      {visible.map((tag) => (
        <span
          key={tag}
          className="inline-flex h-4 max-w-18 shrink-0 items-center truncate rounded-sm bg-sidebar-row-hover px-1 text-3xs leading-none text-sidebar-muted-foreground"
        >
          #{tag}
        </span>
      ))}
      {overflow > 0 ? (
        <span className="inline-flex h-4 shrink-0 items-center rounded-sm bg-sidebar-row-hover px-1 text-3xs leading-none text-sidebar-muted-foreground tabular-nums">
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}
