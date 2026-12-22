/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { CalendarClockIcon } from "lucide-react";

import { useSshStore } from "~/cn/ssh/sshStore.cn";
import { SidebarHeaderIconButton } from "~/components/sidebar/SidebarThreadHeader";
import { useEnvironmentQueryData } from "~/state/query";

import { hasAbnormalEnabledTask } from "./scheduledTasksPanel.logic";
import { useScheduledTasksStore } from "./scheduledTasksStore.cn";
import { useScheduledTasksAtom } from "./useScheduledTasksAtom.cn";

export function ScheduledTasksSidebarToggle() {
  const tasks = useEnvironmentQueryData(useScheduledTasksAtom().atom)?.tasks;
  const openPanel = useScheduledTasksStore((store) => store.openPanel);
  return (
    <SidebarHeaderIconButton
      label="定时任务"
      onClick={(event) => {
        // The panel replaces the thread list in the same scroll viewport, which clamps the list's offset.
        const viewport = event.currentTarget
          .closest('[data-slot="sidebar-inner"]')
          ?.querySelector('[data-slot="scroll-area-viewport"]');
        useSshStore.getState().setOpen(false);
        openPanel(viewport?.scrollTop ?? 0);
      }}
    >
      <CalendarClockIcon />
      {hasAbnormalEnabledTask(tasks) ? (
        <span
          aria-hidden
          className="absolute right-1 top-1 size-1.5 rounded-full bg-destructive ring-2 ring-sidebar"
        />
      ) : null}
    </SidebarHeaderIconButton>
  );
}
