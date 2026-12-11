import { activeDateKey } from "@t3tools/client-runtime/active-date-cn";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

type FolderThread = Parameters<typeof resolveThreadListStatus>[0] & {
  readonly title: string;
  readonly createdAt?: string;
  readonly latestUserAuthoredMessageAt?: string | null;
};

// Needs-you and failed stay above ready (unseen and seen together), then waiting, then working.
function folderStatusTier(thread: FolderThread): number {
  switch (resolveThreadListStatus(thread)) {
    case "input":
    case "approval":
    case "request":
    case "limited":
      return 0;
    case "failed":
      return 1;
    case "ready":
      return 2;
    case "waiting":
      return 3;
    default:
      return 4;
  }
}

const DATED_TITLE = /^(\d{2})(\d{2})_(.*)$/;
const UNDATED = -10000;

// `MMDD_<rest>` titles: newest day first, then the rest; a day after today is last year's.
// A title without the prefix takes its activity date on the same scale.
function titleKey(thread: FolderThread, now: Date): { day: number; rest: string } {
  const today = (now.getMonth() + 1) * 100 + now.getDate();
  const match = DATED_TITLE.exec(thread.title);
  if (match) {
    const day = Number(match[1]) * 100 + Number(match[2]);
    return { day: day > today ? day - 10000 : day, rest: match[3] ?? "" };
  }
  const active =
    thread.createdAt === undefined
      ? null
      : activeDateKey({ ...thread, createdAt: thread.createdAt }, now);
  return active === null ? { day: UNDATED, rest: "" } : { day: active, rest: thread.title };
}

/**
 * Needs-you threads first, running threads last; within a tier `MMDD_` titles go newest day
 * first, then by the rest of the title. Titles without the prefix sort by activity date; ties keep the incoming (send-time) order.
 */
export function sortFolderThreadsByStatus<T extends FolderThread>(
  threads: readonly T[],
  now: Date = new Date(),
): T[] {
  return threads
    .map((thread, index) => ({
      thread,
      index,
      tier: folderStatusTier(thread),
      ...titleKey(thread, now),
    }))
    .toSorted(
      (a, b) =>
        a.tier - b.tier ||
        b.day - a.day ||
        (a.rest < b.rest ? -1 : a.rest > b.rest ? 1 : 0) ||
        a.index - b.index,
    )
    .map(({ thread }) => thread);
}

type Grouped = { readonly group?: unknown };

/**
 * 用户 12-11：置顶、常规、「工作中」三个区里未分组的会话排在所有分组前面，两部分内部各自保持原顺序。
 * 面板「列表与分组」关掉时（`enabled` 为 false）保持上游的穿插顺序。
 * 只改显示顺序，不改 order key；拖放算 key 时按同类邻居取边界（见 Sidebar.logic.ts 的 `lead`）。
 * 文件夹视图里常规区不显示分组，不动。
 */
export function ungroupedFirstSections<
  T extends {
    readonly pinnedThreads: readonly Grouped[];
    readonly activeThreads: readonly Grouped[];
    readonly workingThreads: readonly Grouped[];
  },
>(enabled: boolean, folderView: boolean, sections: T): T {
  if (!enabled) return sections;
  const ungroupedFirst = <R extends Grouped>(threads: readonly R[]) => [
    ...threads.filter((thread) => !thread.group),
    ...threads.filter((thread) => thread.group),
  ];
  return {
    ...sections,
    pinnedThreads: ungroupedFirst(sections.pinnedThreads),
    activeThreads: folderView ? sections.activeThreads : ungroupedFirst(sections.activeThreads),
    workingThreads: ungroupedFirst(sections.workingThreads),
  };
}
