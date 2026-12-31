import { cn } from "~/lib/utils";
import type { sidebarGroupDropIndicator } from "./sidebarGroupDrag.cn";

export function SidebarGroupDropCue({
  indicator,
}: {
  indicator: NonNullable<ReturnType<typeof sidebarGroupDropIndicator>>;
}) {
  const inside = indicator.placement === "inside";
  return (
    <li
      role="presentation"
      aria-hidden
      data-sidebar-group-drop={indicator.placement}
      className={cn(
        "pointer-events-none absolute end-1 z-40 list-none",
        inside
          ? "rounded-md border-2 border-ring bg-ring/15"
          : "h-0.5 -translate-y-1/2 rounded-full bg-ring",
      )}
      style={{
        insetInlineStart: `calc(var(--spacing) * ${indicator.depth * 3 + 1})`,
        top: indicator.top + (inside ? 5 : 0),
        ...(inside ? { height: indicator.height - 5 } : {}),
      }}
    />
  );
}
