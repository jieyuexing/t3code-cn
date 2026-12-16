import { threadDateKey } from "@t3tools/client-runtime/active-date-cn";
import { searchThreadList } from "@t3tools/client-runtime/state/thread-list";

import { useSidebarListOption } from "./sidebar/sidebarListOptions.cn";

type DatedThread = {
  readonly title: string;
  readonly createdAt?: string;
  readonly latestUserAuthoredMessageAt?: string | null;
};

/** 按日期倒序排前（标题前缀，没有前缀用活动日期），同日及无日期的保持原序。 */
export function sortByTitleDateDesc<T extends DatedThread>(
  threads: readonly T[],
  now: number,
): T[] {
  const nowDate = new Date(now);
  return threads
    .map((thread) => ({ thread, key: threadDateKey(thread, nowDate)?.yyyymmdd ?? 0 }))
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
