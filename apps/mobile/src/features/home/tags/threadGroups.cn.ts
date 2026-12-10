/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadGroup } from "@t3tools/contracts";

const MAX_GROUP_NAME_LENGTH = 80;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

export interface MobileThreadGroupOption {
  readonly group: ThreadGroup;
  readonly count: number;
}

export interface MobileThreadGroupChange {
  readonly thread: EnvironmentThreadShell;
  readonly group: ThreadGroup | null;
}

export type NormalizeGroupNameResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

export function normalizeGroupNameInput(raw: string): NormalizeGroupNameResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, error: "分组名不能为空" };
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    return { ok: false, error: "分组名只能是单行文本，不能包含控制字符" };
  }
  if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
    return { ok: false, error: `分组名长度不能超过 ${MAX_GROUP_NAME_LENGTH} 个字符` };
  }
  return { ok: true, value: trimmed };
}

/** 汇总所有未归档/未删除会话中的分组列表及成员数，按名称排序（兼容 Hermes，不用 toSorted）。 */
export function collectMobileThreadGroupOptions(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "archivedAt" | "deletedAt" | "group">>,
): ReadonlyArray<MobileThreadGroupOption> {
  const visible = threads.filter((t) => t.archivedAt == null && t.deletedAt == null);
  const grouped = threadGroups(visible);
  return [...grouped.values()]
    .map((members) => ({
      group: members[0]!.group!,
      count: members.length,
    }))
    .sort((left, right) => left.group.name.localeCompare(right.group.name, "zh-CN"));
}

/** 查找已有同名分组（忽略大小写），与桌面端一致避免产生两个重名分组。 */
export function findExistingGroupByName(
  options: ReadonlyArray<MobileThreadGroupOption>,
  name: string,
): ThreadGroup | null {
  const needle = name.trim().toLowerCase();
  if (needle.length === 0) return null;
  return options.find((item) => item.group.name.trim().toLowerCase() === needle)?.group ?? null;
}

/** 重命名或解散分组覆盖该分组内全部成员（含被筛选或归档隐藏的会话）。 */
export function buildGroupMembersChanges(
  allThreads: ReadonlyArray<EnvironmentThreadShell>,
  groupId: string,
  nextGroup: ThreadGroup | null,
): ReadonlyArray<MobileThreadGroupChange> {
  return allThreads
    .filter((thread) => thread.group?.id === groupId)
    .map((thread) => ({ thread, group: nextGroup }));
}

const STALE_GROUP_HINT =
  "这条会话的分组已在其他端改过，手机列表还没同步到。请等列表刷新（或重开 App）后再操作。";

// 服务端按 expectedGroup 拒绝时只回英文 cause，这里换成能照着做的中文提示。
export function describeGroupUpdateError(message: string | null | undefined): string {
  if (!message) return "分组更新失败，请稍后重试";
  return message.includes("thread group changed") ? STALE_GROUP_HINT : message;
}
