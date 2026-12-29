import type { CDPSession } from "playwright-core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { untilDrawn } from "./PreviewStill.cn.ts";

beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

/** `answers` 依次是页面对「画出一帧了吗」的回答；`never` 是页面没回应，`gone` 是页面跳走了。 */
const pageAnswering = (...answers: Array<boolean | "never" | "gone">) =>
  ({
    send: async (method: string) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      const value = answers.shift() ?? "never";
      if (value === "gone") throw new Error("Execution context was destroyed.");
      return value === "never" ? new Promise(() => {}) : { result: { value } };
    },
  }) as never as CDPSession;

const outcome = async (cdp: CDPSession) => {
  const answer = untilDrawn(cdp, 15_000).then(
    () => "放行",
    (cause: Error) => cause.message,
  );
  await vi.runAllTimersAsync();
  return { answer: await answer, waitedMs: vi.getMockedSystemTime()!.valueOf() };
};

it("画过帧的页面马上放行，不多等", async () => {
  expect(await outcome(pageAnswering(true))).toEqual({ answer: "放行", waitedMs: 0 });
});

it("等的时候页面正好跳转，就等新页面画出来", async () => {
  expect(await outcome(pageAnswering("gone", true))).toEqual({ answer: "放行", waitedMs: 0 });
});

it("页面一直没画出来时说明按键没发，等待有上限", async () => {
  const { answer, waitedMs } = await outcome(pageAnswering("never", "never", false));
  expect(answer).toContain("nothing was typed");
  expect(waitedMs).toBeLessThanOrEqual(1_500);
});

it("页面正忙、问不出来时照旧发键，不拦", async () => {
  const { answer, waitedMs } = await outcome(pageAnswering("never", "never", "never"));
  expect(answer).toBe("放行");
  expect(waitedMs).toBeLessThanOrEqual(1_500);
});
