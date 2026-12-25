/** 首帧遮罩的看门记录：超时、加载失败、网页进程反复退出时揭开遮罩，并给一行可截图的诊断。 */
export interface LoadTrace {
  readonly since: number;
  readonly progress: number;
  readonly lastEvent: string;
  /** 一分钟内网页进程被系统终止的时刻。 */
  readonly terminations: ReadonlyArray<number>;
  readonly blocked: string | null;
  readonly error: string | null;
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
  };
}

export function recordTermination(times: ReadonlyArray<number>, now: number) {
  return [...times.filter((at) => now - at < CRASH_WINDOW_MS), now];
}

/** 一直重载也只会反复退出，停下来交给用户。 */
export function crashLooping(times: ReadonlyArray<number>) {
  return times.length >= CRASH_LIMIT;
}

/** 诊断会被截图发出去：只留协议和域名，账号、路径与查询参数都不带。 */
export function redactedAddress(url: string) {
  try {
    const { protocol, host } = new URL(url);
    return host ? `${protocol}//${host}` : protocol;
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
