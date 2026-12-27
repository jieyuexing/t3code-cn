import { firstSendThreadGroup } from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

import {
  readEnvironmentThreadGroupNesting,
  readEnvironmentThreadGroupsEnabled,
  readThreadShells,
} from "../state/entities";

/**
 * The group a group draft's first send starts its thread in, under the group's current name.
 * Undefined when the draft has no group, the machine it sends to has Thread groups off, or the
 * group is a subgroup that machine would save without its parents.
 */
export function draftSendGroup(
  group: ThreadGroup | undefined,
  environmentId: EnvironmentId,
): ThreadGroup | undefined {
  if (!group || !readEnvironmentThreadGroupsEnabled(environmentId)) return undefined;
  const nests = readEnvironmentThreadGroupNesting(environmentId);
  return firstSendThreadGroup(group, readThreadShells(), nests).group;
}
