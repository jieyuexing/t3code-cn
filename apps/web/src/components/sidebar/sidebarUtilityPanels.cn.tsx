import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  ScheduledTasksSidebarHeader,
  ScheduledTasksSidebarPanel,
} from "~/cn/scheduledTasks/ScheduledTasksSidebarPanel";
import { ScheduledTasksSidebarToggle } from "~/cn/scheduledTasks/ScheduledTasksSidebarToggle";
import { useScheduledTasksStore } from "~/cn/scheduledTasks/scheduledTasksStore.cn";
import { SshSidebarPanel } from "~/cn/ssh/SshSidebarPanel";
import { SshSidebarToggle } from "~/cn/ssh/SshSidebarToggle";
import { useSshStore } from "~/cn/ssh/sshStore.cn";

export function useSidebarUtilityPanels(threadRef: ScopedThreadRef | null) {
  const sshOpen = useSshStore((store) => store.open);
  const scheduledOpen = useScheduledTasksStore((store) => store.open);
  return {
    open: sshOpen || scheduledOpen,
    hideHeader: sshOpen,
    replaceHeader: scheduledOpen,
    header: scheduledOpen ? <ScheduledTasksSidebarHeader /> : null,
    toggles: (
      <>
        <SshSidebarToggle />
        <ScheduledTasksSidebarToggle />
      </>
    ),
    panel: sshOpen ? (
      <SshSidebarPanel threadRef={threadRef} />
    ) : scheduledOpen ? (
      <ScheduledTasksSidebarPanel />
    ) : null,
  };
}
