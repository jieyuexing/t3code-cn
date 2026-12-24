import { type ScopedThreadRef } from "@t3tools/contracts/environment";

import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

export function useThreadTags() {
  const executeSetTag = useOrchestrationCommand(threadEnvironment.setTag, { reportFailure: false });

  const setThreadTag = (target: ScopedThreadRef, tag: string, tagged: boolean) =>
    executeSetTag({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        tag,
        tagged,
      },
    });

  return { setThreadTag };
}
