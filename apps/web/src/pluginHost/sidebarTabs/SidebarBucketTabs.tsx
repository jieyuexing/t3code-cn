/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { cn } from "~/lib/utils";

import { SIDEBAR_TABS, SIDEBAR_TAB_LABELS, type SidebarTab } from "./sidebarTabs.logic";

export interface SidebarBucketTabsProps {
  readonly tab: SidebarTab;
  readonly onTabChange: (tab: SidebarTab) => void;
  readonly etechCount: number;
}

export function SidebarBucketTabs(props: SidebarBucketTabsProps) {
  const { tab, onTabChange, etechCount } = props;
  return (
    <div role="tablist" aria-label="侧栏分桶" className="mt-1.5 flex h-7 w-full items-center gap-1">
      {SIDEBAR_TABS.map((id) => {
        const selected = tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onTabChange(id)}
            className={cn(
              "flex h-6 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
              selected
                ? "bg-sidebar-row-active text-sidebar-foreground shadow-2xs"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            <span>{SIDEBAR_TAB_LABELS[id]}</span>
            {id === "etech" && etechCount > 0 ? (
              <span
                data-sidebar-etech-count
                className="rounded-full bg-sidebar-row-hover px-1 text-2xs leading-4 text-sidebar-muted-foreground tabular-nums"
              >
                {etechCount}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
