// oxlint-disable effecttsgo/global-date -- 行内日期按本地时区即时计算，不在 Effect 运行时里。

type ActiveDateSource = {
  readonly createdAt: string;
  readonly latestUserAuthoredMessageAt?: string | null | undefined;
};

function activeDay(
  createdAt: string,
  latestUserAuthoredMessageAt?: string | null | undefined,
): Date | null {
  const day = new Date(latestUserAuthoredMessageAt ?? createdAt);
  return Number.isNaN(day.getTime()) ? null : day;
}

/** 本地时区的 `MM-DD`，时间无法解析时为 null。 */
export function activeDateLabel(thread: ActiveDateSource): string | null {
  const day = activeDay(thread.createdAt, thread.latestUserAuthoredMessageAt);
  if (!day) return null;
  const month = String(day.getMonth() + 1).padStart(2, "0");
  return `${month}-${String(day.getDate()).padStart(2, "0")}`;
}

const TITLE_DATE_PREFIX = /^(\d{2})(\d{2})_(.*)$/;

/**
 * 解析标题 `MMDD_<rest>` 前缀为 yyyymmdd 整数与余部；晚于今天的月日算去年，非法月日或无前缀返回 null。
 */
function parseTitleDatePrefix(
  title: string,
  now: Date,
): { readonly yyyymmdd: number; readonly rest: string } | null {
  const parsed = TITLE_DATE_PREFIX.exec(title);
  if (!parsed) return null;
  const month = Number(parsed[1]);
  const day = Number(parsed[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const monthDay = month * 100 + day;
  const todayMonthDay = (now.getMonth() + 1) * 100 + now.getDate();
  const year = now.getFullYear() - (monthDay > todayMonthDay ? 1 : 0);
  return { yyyymmdd: year * 10000 + monthDay, rest: parsed[3] ?? "" };
}

/**
 * 统一日期排序键（yyyymmdd）：优先取标题 `MMDD_` 前缀，无前缀时取活动日期，均无返回 null。
 */
export function threadDateKey(
  thread: {
    readonly title: string;
    readonly createdAt?: string | undefined;
    readonly latestUserAuthoredMessageAt?: string | null | undefined;
  },
  now: Date,
): { readonly yyyymmdd: number; readonly rest: string } | null {
  const titled = parseTitleDatePrefix(thread.title, now);
  if (titled !== null) return titled;
  if (thread.createdAt === undefined) return null;
  const day = activeDay(thread.createdAt, thread.latestUserAuthoredMessageAt);
  if (!day) return null;
  const yyyymmdd = day.getFullYear() * 10000 + (day.getMonth() + 1) * 100 + day.getDate();
  return { yyyymmdd, rest: thread.title };
}
