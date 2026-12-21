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
  const setOpen = useScheduledTasksStore((store) => store.setOpen);
  return (
    <SidebarHeaderIconButton
      label="定时任务"
      onClick={() => {
        useSshStore.getState().setOpen(false);
        setOpen(true);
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
