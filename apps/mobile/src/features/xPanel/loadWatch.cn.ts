/** 首帧遮罩的看门记录：超时、加载失败、网页进程反复退出时揭开遮罩，并给一行可截图的诊断。 */
export type Stall = "slow" | "failed" | null;

export interface LoadTrace {
  readonly since: number;
  readonly progress: number;
  readonly lastEvent: string;
  /** 一分钟内网页进程被系统终止的时刻。 */
  readonly terminations: ReadonlyArray<number>;
  readonly blocked: string | null;
  readonly error: string | null;
  /** 正在打开的地址。 */
  readonly opening: string | null;
  /** 页面已经画出过。 */
  readonly shown: boolean;
}

const CRASH_WINDOW_MS = 60_000;
const CRASH_LIMIT = 3;

export function newLoadTrace(since: number): LoadTrace {
  return {
    since,
    progress: 0,
    lastEvent: "无",
    terminations: [],
    blocked: null,
    error: null,
    opening: null,
    shown: false,
  };
}

export function recordTermination(times: ReadonlyArray<number>, now: number) {
  return [...times.filter((at) => now - at < CRASH_WINDOW_MS), now];
}

/** 一直重载也只会反复退出，停下来交给用户。 */
export function crashLooping(times: ReadonlyArray<number>) {
  return times.length >= CRASH_LIMIT;
}

/** 两个地址不同，但去掉 # 片段后相同：页内跳转，没有重新加载。 */
function fragmentOnlyChange(from: string | null, to: string) {
  return from !== null && from !== to && from.split("#")[0] === to.split("#")[0];
}

/** 页面画出过才算换了新页、重新计时；在那之前的重定向和反复跳转接着累计总等待。 */
export function startNavigation(trace: LoadTrace, url: string, now: number): LoadTrace {
  if (fragmentOnlyChange(trace.opening, url)) return { ...trace, opening: url };
  return {
    ...trace,
    ...(trace.shown ? { since: now, progress: 0, shown: false } : {}),
    opening: url,
    lastEvent: "loadStart",
    error: null,
  };
}

/**
 * 页面画出首帧或加载结束后提示还留不留。`painted` 是画出首帧的页面地址，加载结束事件传 null：
 * 失败也会发加载结束，且打开新地址失败时旧页面还在、首帧上报可能迟到，
 * 所以失败提示只在正打开的地址画出来时收掉。
 */
export function stallAfterReveal(
  stall: Stall,
  painted: string | null,
  opening: string | null,
): Stall {
  return stall === "failed" && (painted === null || painted !== opening) ? "failed" : null;
}

/** 诊断会被截图发出去：网页地址只留协议和域名，其他地址的“域名”位置可能是号码或账号，只留协议。 */
export function redactedAddress(url: string) {
  try {
    const { protocol, host } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? `${protocol}//${host}` : protocol;
  } catch {
    return "无法解析的地址";
  }
}

export function describeLoad(trace: LoadTrace, now: number, desktop: boolean) {
  return [
    desktop ? "桌面版" : "手机版",
    `已等 ${Math.floor((now - trace.since) / 1000)} 秒`,
    `进度 ${Math.round(trace.progress * 100)}%`,
    `最后事件 ${trace.lastEvent}`,
    `进程终止 ${trace.terminations.length} 次`,
    ...(trace.error === null ? [] : [`错误 ${trace.error}`]),
    ...(trace.blocked === null ? [] : [`拦截 ${trace.blocked}`]),
  ].join(" · ");
}
