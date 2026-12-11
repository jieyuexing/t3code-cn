// @effect-diagnostics globalDate:off -- 行内日期按本地时区即时计算，不在 Effect 运行时里。

type ActiveDateSource = {
  readonly createdAt: string;
  readonly latestUserAuthoredMessageAt?: string | null | undefined;
};

/** 会话的活动时间：最近一条用户消息，没有就用创建时间。 */
export function activeDate(thread: ActiveDateSource): string {
  return thread.latestUserAuthoredMessageAt ?? thread.createdAt;
}

function activeDay(thread: ActiveDateSource): Date | null {
  const day = new Date(activeDate(thread));
  return Number.isNaN(day.getTime()) ? null : day;
}

/** 本地时区的 `MM-DD`，时间无法解析时为 null。 */
export function activeDateLabel(thread: ActiveDateSource): string | null {
  const day = activeDay(thread);
  if (!day) return null;
  const month = String(day.getMonth() + 1).padStart(2, "0");
  return `${month}-${String(day.getDate()).padStart(2, "0")}`;
}

/**
 * 与 `MMDD_` 标题前缀同一刻度的排序键：月日数加整年偏移（今年 0，去年 -10000），
 * 所以晚于今天的前缀月日按去年算时与它对得上。时间无法解析时为 null。
 */
export function activeDateKey(thread: ActiveDateSource, now: Date): number | null {
  const day = activeDay(thread);
  if (!day) return null;
  const monthDay = (day.getMonth() + 1) * 100 + day.getDate();
  return (day.getFullYear() - now.getFullYear()) * 10000 + monthDay;
}
