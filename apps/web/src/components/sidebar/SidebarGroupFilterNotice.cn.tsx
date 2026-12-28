import { threadGroupPathLabel } from "@t3tools/client-runtime/state/thread-group-tree";
import { T, useGT } from "gt-react";
import { CircleAlertIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { useSidebarGroupFilter } from "./sidebarGroupFilter.cn";

type Filter = ReturnType<typeof useSidebarGroupFilter>;

export function SidebarGroupFilter({
  filter,
  onChange,
}: {
  readonly filter: Filter;
  readonly onChange: () => void;
}) {
  const gt = useGT();
  if (!filter.active) return null;
  const label = filter.only
    ? gt`Only showing “${{ group: filter.only.name }}”`
    : filter.hidden.length === 1
      ? gt`1 hidden group`
      : gt`${{ count: filter.hidden.length }} hidden groups`;
  const pendingLabel =
    filter.pendingCount === 1
      ? gt`1 needs attention`
      : gt`${{ count: filter.pendingCount }} need attention`;
  const clear = () => {
    onChange();
    filter.clear();
  };
  const restoreButton = <Button variant="ghost" size="xs" className="shrink-0" />;
  return (
    <div
      className="flex min-w-0 items-center gap-1 px-2 text-2xs text-muted-foreground"
      data-sidebar-group-filter
    >
      <SharedTooltipTrigger
        label={label}
        render={<span className="min-w-0 flex-1 truncate" aria-live="polite" />}
      >
        {label}
      </SharedTooltipTrigger>
      {filter.pendingCount > 0 ? (
        <SharedTooltipTrigger
          label={pendingLabel}
          render={
            <span
              className="flex shrink-0 items-center gap-0.5 text-warning"
              data-sidebar-filter-pending
            />
          }
        >
          <CircleAlertIcon aria-hidden="true" className="size-3" />
          <span aria-hidden="true">{filter.pendingCount}</span>
          <span className="sr-only">{pendingLabel}</span>
        </SharedTooltipTrigger>
      ) : null}
      {filter.hidden.length > 1 ? (
        <Menu>
          <MenuTrigger render={restoreButton}>
            <T>Restore</T>
          </MenuTrigger>
          <MenuPopup align="end" className="w-52 max-w-[min(13rem,calc(100vw-2rem))]">
            <MenuItem onClick={clear}>
              <T>Show all groups</T>
            </MenuItem>
            {filter.hidden.map((group) => (
              <MenuItem
                key={group.id}
                onClick={() => {
                  onChange();
                  filter.restore(group.id);
                }}
              >
                <span className="min-w-0 truncate">
                  {gt`Restore “${{ group: threadGroupPathLabel(group) }}”`}
                </span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : (
        <Button variant="ghost" size="xs" className="shrink-0" onClick={clear}>
          <T>Restore</T>
        </Button>
      )}
    </div>
  );
}
