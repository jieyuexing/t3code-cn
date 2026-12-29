import { activeDateLabel } from "@t3tools/client-runtime/active-date-cn";
import type { ReactNode } from "react";

interface DatedThread {
  readonly createdAt: string;
  readonly latestUserAuthoredMessageAt?: string | null | undefined;
}

/**
 * The row item 「活动日期」, the day the thread was last pushed forward. Null when there is none,
 * so its line can fold.
 */
export function activeDateNode(thread: DatedThread): ReactNode {
  const label = activeDateLabel(thread);
  return label === null ? null : (
    <span
      data-sidebar-thread-active-date
      className="inline-flex h-4 shrink-0 items-center px-0.5 text-3xs leading-none text-sidebar-muted-foreground/70 tabular-nums"
    >
      {label}
    </span>
  );
}

/** The date as a line of its own under the title, for one-line folder rows. */
export function SidebarActiveDateLine(props: { readonly children: ReactNode }) {
  return (
    <div className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1 overflow-x-clip">
      {props.children}
    </div>
  );
}
