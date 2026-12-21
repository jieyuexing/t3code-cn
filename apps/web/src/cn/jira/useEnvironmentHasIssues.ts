import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";

import { environmentPresentations } from "~/state/presentation";

export function useEnvironmentHasIssues(environmentId: EnvironmentId): boolean {
  return useAtomValue(
    environmentPresentations.serverConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.issues === true,
  );
}
