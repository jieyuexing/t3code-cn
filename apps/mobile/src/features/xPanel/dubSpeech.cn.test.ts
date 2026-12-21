import { describe, expect, it, vi } from "vite-plus/test";

import { createDubSpeech, speakLanguage, type SpeechEngine } from "./dubSpeech.cn";

function fakeEngine() {
  const spoken: Array<Parameters<SpeechEngine["speak"]>> = [];
  const stop = vi.fn();
  const engine: SpeechEngine = { speak: (...args) => void spoken.push(args), stop };
  return { engine, spoken, stop };
}

describe("dubSpeech", () => {
  it("一次只读一条，前一条读完才开下一条", async () => {
    const { engine, spoken } = fakeEngine();
    const speech = createDubSpeech(engine);
    const first = speech.speak("s", "a", "一", 1);
    const second = speech.speak("s", "b", "二", 1);
    expect(spoken).toHaveLength(1);
    spoken[0]?.[1].onDone();
    expect(await first).toBe("done");
    expect(spoken).toHaveLength(2);
    spoken[1]?.[1].onDone();
    expect(await second).toBe("done");
  });

  it("同 id 重复请求、排队过多都直接拒绝", async () => {
    const { engine, spoken } = fakeEngine();
    const speech = createDubSpeech(engine);
    void speech.speak("s", "a", "一", 1);
    expect(await speech.speak("s", "a", "一", 1)).toBe("duplicate");
    for (let i = 0; i < 8; i += 1) void speech.speak("s", `q${i}`, "x", 1);
    expect(await speech.speak("s", "overflow", "x", 1)).toBe("busy");
    expect(spoken).toHaveLength(1);
  });

  it("引擎出错回 error，引擎迟到的回调不会误结束下一条", async () => {
    const { engine, spoken } = fakeEngine();
    const speech = createDubSpeech(engine);
    const first = speech.speak("s", "a", "一", 1);
    const second = speech.speak("s", "b", "二", 1);
    spoken[0]?.[1].onError();
    expect(await first).toBe("error");
    spoken[0]?.[1].onStopped();
    spoken[0]?.[1].onDone();
    expect(spoken).toHaveLength(2);
    spoken[1]?.[1].onDone();
    expect(await second).toBe("done");
  });

  it("超时会停引擎并回 timeout", async () => {
    vi.useFakeTimers();
    try {
      const { engine, stop } = fakeEngine();
      const speech = createDubSpeech(engine, { timeoutMs: 1000 });
      const pending = speech.speak("s", "a", "一", 1);
      vi.advanceTimersByTime(1000);
      expect(await pending).toBe("timeout");
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stop 只停对应 id：排队中的直接移除，不动引擎；正在读的才停引擎", async () => {
    const { engine, spoken, stop } = fakeEngine();
    const speech = createDubSpeech(engine);
    const first = speech.speak("s", "a", "一", 1);
    const queued = speech.speak("s", "b", "二", 1);
    expect(speech.stop("s", "missing")).toBe(false);
    expect(speech.stop("other", "a")).toBe(false);
    expect(speech.stop("s", "b")).toBe(true);
    expect(await queued).toBe("stopped");
    expect(stop).not.toHaveBeenCalled();
    expect(speech.stop("s", "a")).toBe(true);
    expect(await first).toBe("stopped");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(spoken).toHaveLength(1);
  });

  it("stopScope 清掉该 scope 的全部，别的 scope 继续读", async () => {
    const { engine, spoken, stop } = fakeEngine();
    const speech = createDubSpeech(engine);
    const a = speech.speak("s1", "a", "一", 1);
    const b = speech.speak("s2", "b", "二", 1);
    const c = speech.speak("s1", "c", "三", 1);
    speech.stopScope("s1");
    expect(await a).toBe("stopped");
    expect(await c).toBe("stopped");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(spoken).toHaveLength(2);
    spoken[1]?.[1].onDone();
    expect(await b).toBe("done");
  });
});

describe("dubSpeech 语言与 stop 失败", () => {
  it("安卓只收纯语言码 zh，iOS 用 zh-CN，语言由创建时指定", () => {
    expect(speakLanguage("android")).toBe("zh");
    expect(speakLanguage("ios")).toBe("zh-CN");
    const { engine, spoken } = fakeEngine();
    void createDubSpeech(engine, { language: "zh" }).speak("s", "a", "一", 1);
    expect(spoken[0]?.[1].language).toBe("zh");
  });

  it("stop 返回被拒绝的 Promise 时被捕获，同步抛错也不影响队列", async () => {
    const rejected = Promise.reject(new Error("native"));
    const caught = vi.spyOn(rejected, "catch");
    for (const stop of [
      () => rejected,
      () => {
        throw new Error("sync");
      },
    ]) {
      const spoken: Array<Parameters<SpeechEngine["speak"]>> = [];
      const speech = createDubSpeech({ speak: (...args) => void spoken.push(args), stop });
      const pending = speech.speak("s", "a", "一", 1);
      speech.stop("s", "a");
      expect(await pending).toBe("stopped");
    }
    expect(caught).toHaveBeenCalledTimes(1);
  });
});
