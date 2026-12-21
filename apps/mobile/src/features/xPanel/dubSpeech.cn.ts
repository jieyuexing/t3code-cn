// X 页 KISS 配音的本机中文朗读备用：一次只读一条，其余排队；按 scope（WebView 实例）加 id 精确停，
// 不碰别处（划词学英语、会话朗读）自己发起的朗读。引擎注入，便于单测。

export interface SpeechEngine {
  speak(
    text: string,
    options: {
      readonly language: string;
      readonly rate: number;
      readonly onDone: () => void;
      readonly onStopped: () => void;
      readonly onError: () => void;
    },
  ): void;
  stop(): unknown;
}

export type SpeakOutcome = "done" | "stopped" | "error" | "timeout" | "busy" | "duplicate";

const MAX_QUEUED = 8;
export const SPEAK_TIMEOUT_MS = 120_000;
export const SPEAK_LANGUAGE = "zh-CN";

interface Entry {
  readonly scope: string;
  readonly id: string;
  readonly text: string;
  readonly rate: number;
  readonly timeoutMs: number;
  readonly resolve: (outcome: SpeakOutcome) => void;
  finish: (outcome: SpeakOutcome) => void;
}

/** 安卓 expo-speech 用 `Locale.Builder().setLanguage()`，只收纯语言码，"zh-CN" 会被当成非法并退回系统默认语言，所以安卓传 "zh"。 */
export const speakLanguage = (platform: string) => (platform === "android" ? "zh" : "zh-CN");

export function createDubSpeech(
  engine: SpeechEngine,
  options: { readonly timeoutMs?: number; readonly language?: string } = {},
) {
  const defaultTimeoutMs = options.timeoutMs ?? SPEAK_TIMEOUT_MS;
  const language = options.language ?? SPEAK_LANGUAGE;
  // expo-speech 的 stop 返回 Promise，原生失败时不捕获会变成未处理的 rejection。
  const stopEngine = () => {
    try {
      void Promise.resolve(engine.stop()).catch(() => undefined);
    } catch {
      // 引擎同步抛错也不影响队列推进
    }
  };
  let active: Entry | null = null;
  const queue: Array<Entry> = [];
  const same = (scope: string, id: string) => (entry: Entry) =>
    entry.scope === scope && entry.id === id;

  const pump = () => {
    if (active !== null) return;
    const entry = queue.shift();
    if (entry === undefined) return;
    active = entry;
    const timer = setTimeout(() => {
      stopEngine();
      entry.finish("timeout");
    }, entry.timeoutMs);
    // 引擎的迟到回调（上一条被停后才到）靠 active !== entry 丢掉，不会误结束下一条。
    entry.finish = (outcome) => {
      if (active !== entry) return;
      clearTimeout(timer);
      active = null;
      entry.resolve(outcome);
      pump();
    };
    engine.speak(entry.text, {
      language,
      rate: entry.rate,
      onDone: () => entry.finish("done"),
      onStopped: () => entry.finish("stopped"),
      onError: () => entry.finish("error"),
    });
  };

  const stopEntry = (entry: Entry) => {
    if (active === entry) {
      stopEngine();
      entry.finish("stopped");
      return;
    }
    const at = queue.indexOf(entry);
    if (at >= 0) queue.splice(at, 1);
    entry.resolve("stopped");
  };

  return {
    /** 读完才 resolve "done"；被停、出错、超时分别返回对应结果。 */
    speak(
      scope: string,
      id: string,
      text: string,
      rate: number,
      timeoutMs = defaultTimeoutMs,
    ): Promise<SpeakOutcome> {
      const match = same(scope, id);
      if ((active !== null && match(active)) || queue.some(match)) {
        return Promise.resolve("duplicate");
      }
      if (queue.length >= MAX_QUEUED) return Promise.resolve("busy");
      return new Promise((resolve) => {
        queue.push({ scope, id, text, rate, timeoutMs, resolve, finish: () => {} });
        pump();
      });
    },
    /** 只停这个 scope 下这个 id；没有在读或排队返回 false。 */
    stop(scope: string, id: string): boolean {
      const match = same(scope, id);
      const entry = active !== null && match(active) ? active : queue.find(match);
      if (entry === undefined) return false;
      stopEntry(entry);
      return true;
    },
    /** 切页、切后台、销毁时清掉这个 WebView 的全部朗读。 */
    stopScope(scope: string): void {
      for (const entry of queue.filter((item) => item.scope === scope)) stopEntry(entry);
      if (active !== null && active.scope === scope) stopEntry(active);
    },
  };
}

export type DubSpeech = ReturnType<typeof createDubSpeech>;
