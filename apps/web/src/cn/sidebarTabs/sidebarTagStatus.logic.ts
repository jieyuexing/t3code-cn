import {
  resolveThreadLastVisitedAt,
  resolveThreadStatusPill,
  type ThreadStatusPill,
} from "~/components/Sidebar.logic";

const PRIORITY = { approval: 0, input: 0, failed: 1, done: 2, working: 3 } as const;

export type SidebarTagThreadStatus = Pick<ThreadStatusPill, "dotClass" | "pulse"> & {
  readonly kind: keyof typeof PRIORITY;
};

export interface SidebarTagStatus extends SidebarTagThreadStatus {
  readonly count: number;
}

export function resolveSidebarTagThreadStatus(
  thread: Parameters<typeof resolveThreadStatusPill>[0]["thread"],
  localLastVisitedAt?: string,
): SidebarTagThreadStatus | null {
  const pill = resolveThreadStatusPill({
    thread: {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    },
  });
  if (pill === null) return null;
  const { dotClass, pulse } = pill;
  if (pulse) return { kind: "working", dotClass, pulse };

  // 上游 pill 只有未翻译的消息键，用它区分状态，避免重写会话状态判定。
  switch (pill.label) {
    case "Pending Approval":
      return { kind: "approval", dotClass, pulse };
    case "Needs you":
    case "Awaiting Input":
      return { kind: "input", dotClass, pulse };
    case "Failed":
      return { kind: "failed", dotClass, pulse };
    case "Completed":
      return { kind: "done", dotClass, pulse };
    default:
      return null;
  }
}

export function addSidebarTagStatus(
  current: SidebarTagStatus | undefined,
  next: SidebarTagThreadStatus,
): SidebarTagStatus {
  if (!current || PRIORITY[next.kind] < PRIORITY[current.kind]) {
    return { ...next, count: 1 };
  }
  if (PRIORITY[next.kind] > PRIORITY[current.kind]) return current;
  return { ...(next.kind === "approval" ? next : current), count: current.count + 1 };
}
