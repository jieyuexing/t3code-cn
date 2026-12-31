// fork: 嵌套分组的侧栏操作：移动、建子组、改名和解散。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadGroupWrites } from "@t3tools/client-runtime/state/thread-group-retry";
import {
  threadGroupMoves,
  threadGroupMoveTargets,
  threadGroupTarget,
} from "@t3tools/client-runtime/state/thread-group-tree";
import { threadGroupEditTargets } from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react";

import {
  readEnvironmentThreadGroupNesting,
  readEnvironmentThreadGroupsEnabled,
  readConfirmedThreadShells,
  readThreadShells,
} from "../../state/entities";
import {
  openThreadGroupDialog,
  subgroupParent,
  threadsSupportNesting,
  type useSetThreadGroups,
} from "../ThreadGroupDialog";
import { toastManager } from "../ui/toast";
import type { SidebarGroupOutline } from "./sidebarGroupOutlines.cn";

type Thread = EnvironmentThreadShell;

/** Whether the machine can store a member of `group`. An older one drops a subgroup's parents. */
export function canStoreThreadGroup(environmentId: EnvironmentId, group: ThreadGroup | null) {
  return (
    readEnvironmentThreadGroupsEnabled(environmentId) &&
    (!group?.parents?.length || readEnvironmentThreadGroupNesting(environmentId))
  );
}

/** Where the group can move, or null when a member's machine cannot store nested groups. */
export function readThreadGroupMoveTargets({ group }: SidebarGroupOutline) {
  const loaded = readThreadShells();
  return threadsSupportNesting(threadGroupEditTargets(loaded, group.id))
    ? threadGroupMoveTargets(loaded, group.id)
    : null;
}

/** Opens the dialog for a new subgroup of the group all of `threads` share. */
export function openSubgroupDialog(threads: readonly Thread[]) {
  const parent = subgroupParent(threads);
  if (parent) openThreadGroupDialog({ kind: "add", threads, parent });
}

export function useThreadGroupActions(input: {
  readonly save: ReturnType<typeof useSetThreadGroups>;
  /** Tells the user when the connection cannot change them. */
  readonly checkWritable: (threads: readonly Thread[]) => boolean;
}) {
  const gt = useGT();
  const fail = (title: string) => {
    toastManager.add({ type: "error", title });
  };
  const failChanged = () =>
    fail(gt`The thread group changed. Review its membership and try again.`);
  return {
    move: async (
      groupId: string,
      parent: ThreadGroup | null,
      available?: (threads: readonly Thread[]) => boolean,
    ): Promise<boolean> => {
      const changes = threadGroupMoves(readThreadShells(), groupId, parent);
      if (changes === null) {
        failChanged();
        return false;
      }
      const moved = changes.map((change) => change.thread);
      if (!threadsSupportNesting(moved)) {
        fail(gt`Update the server to move this group`);
        return false;
      }
      if (!input.checkWritable(moved)) return false;
      if (available && !available(moved)) {
        fail(gt`Thread action unavailable`);
        return false;
      }
      return (await input.save(changes)).length === 0;
    },
    edit: (
      kind: "rename" | "dissolve" | "subgroup",
      group: ThreadGroup,
      loaded: readonly Thread[],
    ) => {
      const threads = threadGroupEditTargets(loaded, group.id);
      if (!input.checkWritable(threads)) return;
      openThreadGroupDialog(
        kind === "subgroup"
          ? { kind: "add", threads, parent: group, pick: true }
          : { kind, group, threads },
      );
    },
    /**
     * The group a finished drop saves: the target may have moved, or been ungrouped, while the
     * drop's earlier writes ran. Undefined, after telling the user, when it no longer holds.
     */
    dropTarget: (thread: Thread, target: ThreadGroup | null) => {
      const shown = readThreadShells();
      const joined = target && threadGroupTarget(shown, target);
      if (target && !joined) return void failChanged();
      const confirmed = readConfirmedThreadShells();
      const [write] = threadGroupWrites(confirmed, [{ thread, group: joined }], shown);
      if (canStoreThreadGroup(thread.environmentId, write!.group)) return write!.group;
      return void fail(gt`Update the server to use subgroups`);
    },
  };
}
