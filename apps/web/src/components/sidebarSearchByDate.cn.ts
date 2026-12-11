import { activeDateKey } from "@t3tools/client-runtime/active-date-cn";
import { searchThreadList } from "@t3tools/client-runtime/state/thread-list";

import { useSidebarListOption } from "./sidebar/sidebarListOptions.cn";

const TITLE_DATE = /^(\d{2})(\d{2})_/;

/**
 * 会话标题 `MMDD_…` 的日期键 yyyymmdd，晚于今天的月日算去年；不带合法前缀为 0。
 */
export function titleDateKey(title: string, now: number): number {
  const parsed = TITLE_DATE.exec(title);
  if (!parsed) return 0;
  const month = Number(parsed[1]);
  const day = Number(parsed[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return 0;
  const today = new Date(now);
  const monthDay = month * 100 + day;
  const todayMonthDay = (today.getMonth() + 1) * 100 + today.getDate();
  const year = today.getFullYear() - (monthDay > todayMonthDay ? 1 : 0);
  return year * 10000 + monthDay;
}

type DatedThread = {
  readonly title: string;
  readonly createdAt?: string;
  readonly latestUserAuthoredMessageAt?: string | null;
};

// 不带前缀的会话用活动日期，与前缀同一刻度（yyyymmdd）混排。
function threadDateKey(thread: DatedThread, now: number): number {
  const titled = titleDateKey(thread.title, now);
  if (titled !== 0 || thread.createdAt === undefined) return titled;
  const offset = activeDateKey({ ...thread, createdAt: thread.createdAt }, new Date(now));
  return offset === null ? 0 : new Date(now).getFullYear() * 10000 + offset;
}

/** 按日期倒序排前（标题前缀，没有前缀用活动日期），同日及无日期的保持原序。 */
export function sortByTitleDateDesc<T extends DatedThread>(
  threads: readonly T[],
  now: number,
): T[] {
  return threads
    .map((thread) => ({ thread, key: threadDateKey(thread, now) }))
    .sort((left, right) => right.key - left.key)
    .map(({ thread }) => thread);
}

/** 侧栏搜索：沿用上游匹配与截断，`byDate` 时结果再按标题日期倒序（面板「列表与分组」可关）。 */
export function searchThreadListByTitleDate<
  T extends Parameters<typeof searchThreadList>[0][number],
>(
  byDate: boolean,
  ...args: Parameters<typeof searchThreadList<T>>
): { readonly titleMatches: T[]; readonly contentMatches: T[] } {
  const { titleMatches, contentMatches } = searchThreadList(...args);
  if (!byDate) return { titleMatches, contentMatches };
  const now = args[3] ?? Date.now();
  return {
    titleMatches: sortByTitleDateDesc(titleMatches, now),
    contentMatches: sortByTitleDateDesc(contentMatches, now),
  };
}

/** 侧栏用的搜索函数，按面板里「搜索结果按日期从新到旧」开关决定是否按日期排。 */
export function useSearchThreadList() {
  const byDate = useSidebarListOption("searchByDate");
  return <T extends Parameters<typeof searchThreadList>[0][number]>(
    ...args: Parameters<typeof searchThreadList<T>>
  ) => searchThreadListByTitleDate(byDate, ...args);
}
