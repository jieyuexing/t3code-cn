import { usePrimaryEnvironmentId } from "~/state/environments";
import { serverEnvironment } from "~/state/server";

/** The local environment's live task list; null until the primary environment is known. */
export function useScheduledTasksAtom() {
  const environmentId = usePrimaryEnvironmentId();
  return {
    environmentId,
    atom:
      environmentId === null
        ? null
        : serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  };
}
