import { searchThreadList } from "@t3tools/client-runtime/state/thread-list";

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

/** 带日期前缀的会话按日期倒序排前，同日及不带前缀的保持原序。 */
export function sortByTitleDateDesc<T extends { readonly title: string }>(
  threads: readonly T[],
  now: number,
): T[] {
  return threads
    .map((thread) => ({ thread, key: titleDateKey(thread.title, now) }))
    .sort((left, right) => right.key - left.key)
    .map(({ thread }) => thread);
}

/** 侧栏搜索：沿用上游匹配与截断，结果再按标题日期倒序。 */
export function searchThreadListByTitleDate<
  T extends Parameters<typeof searchThreadList>[0][number],
>(
  ...args: Parameters<typeof searchThreadList<T>>
): { readonly titleMatches: T[]; readonly contentMatches: T[] } {
  const { titleMatches, contentMatches } = searchThreadList(...args);
  const now = args[3] ?? Date.now();
  return {
    titleMatches: sortByTitleDateDesc(titleMatches, now),
    contentMatches: sortByTitleDateDesc(contentMatches, now),
  };
}
