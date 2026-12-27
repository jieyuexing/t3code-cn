// fork: 分组的保存依据。界面照常显示还没收到答复的分组改动，算要写什么时不能用：它失败后会退回去。
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot, ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentThreadShell } from "./models.ts";

/** 与界面同一批会话，分组换成服务器已确认的。没有在途改动时就是界面的那一份。 */
export function createConfirmedThreadShellsAtom(input: {
  readonly threadShellsAtom: Atom.Atom<readonly EnvironmentThreadShell[]>;
  readonly confirmedSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly threadGroupsEnabledAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
}) {
  return Atom.make((get): readonly EnvironmentThreadShell[] => {
    const shown = get(input.threadShellsAtom);
    const confirmed = new Map(
      [...new Set(shown.map(({ environmentId }) => environmentId))].map((environmentId) => {
        const threads = get(input.threadGroupsEnabledAtom(environmentId))
          ? (get(input.confirmedSnapshotAtom(environmentId))?.threads ?? [])
          : [];
        return [
          environmentId,
          new Map<ThreadId, ThreadGroup | null>(threads.map(({ id, group = null }) => [id, group])),
        ];
      }),
    );
    let changed = false;
    const threads = shown.map((thread) => {
      const group = confirmed.get(thread.environmentId)!.get(thread.id);
      if (group === undefined || group === (thread.group ?? null)) return thread;
      changed = true;
      return { ...thread, group };
    });
    return changed ? threads : shown;
  });
}
