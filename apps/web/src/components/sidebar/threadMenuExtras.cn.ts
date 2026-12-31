import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, useMessages } from "gt-react";

import { isResearchAction } from "~/cn/researchThreads/researchMenu.cn";
import { useResearchActions } from "~/cn/researchThreads/useResearchActions.cn";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import type { ThreadActionMenuId } from "../threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";

// 侧栏和会话菜单共用。调用者先校验操作权限，未接管的动作继续走上游菜单。
export function useThreadMenuExtras() {
  const m = useMessages();
  const research = useResearchActions();
  const setThreadGroup = useOrchestrationCommand(threadEnvironment.setGroup, {
    reportFailure: false,
  });

  const updateLead = async (thread: EnvironmentThreadShell, groupLead: boolean) => {
    const group = thread.group;
    if (!group) return;
    const result = await setThreadGroup({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, group, expectedGroup: group, groupLead },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to update the thread group")),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
        }),
      );
    }
  };

  return {
    setThreadGroup,
    researchItems: research.menuItems,
    runExtra(action: ThreadActionMenuId, thread: EnvironmentThreadShell) {
      if (isResearchAction(action)) return Promise.resolve(research.run(action, thread));
      if (action === "set-group-lead" || action === "clear-group-lead") {
        return updateLead(thread, action === "set-group-lead");
      }
      return null;
    },
  };
}
