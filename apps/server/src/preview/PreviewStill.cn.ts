// oxlint-disable effecttsgo/global-timers -- Playwright 的 CDP 会话在 Effect 之外运行。
import type { CDPSession } from "playwright-core";

import { ServerBrowserOperationError } from "./ServerBrowserPage.ts";

const DRAW_LIMIT_MS = 1_000;
const ASK_LIMIT_MS = 300;

const failed = (message: string) =>
  new ServerBrowserOperationError({ tag: "PreviewAutomationExecutionError", message });

/** 到点或出错都是 `null`。 */
export const within = async <A>(work: Promise<A>, limitMs: number): Promise<A | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(1, limitMs));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** 在页面自己的隔离环境里运行，网页改不了这里用到的函数。 */
const inPage = async (cdp: CDPSession, declaration: string, args: ReadonlyArray<unknown> = []) => {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "t3-preview-still",
  });
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: declaration,
    executionContextId,
    arguments: args.map((value) => ({ value })),
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.text);
  return result.value as unknown;
};

/** 每个网页只等一次两帧，之后马上返回。 */
const DRAWN = `() => globalThis.t3Drawing ??= new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(globalThis.t3Drawn = true)));
})`;
const DRAWN_YET = `() => globalThis.t3Drawn === true`;

/**
 * 后台桌面标签刚打开、一帧都没画过时，Chromium 会丢掉按键却照样回应，所以发键前先等它画出来。
 * 确定没画出来就报错；页面正忙问不出来时照旧发，按键会排队。
 */
export const untilDrawn = async (cdp: CDPSession, deadlineMs: number) => {
  const until = performance.now() + Math.min(DRAW_LIMIT_MS, (deadlineMs - performance.now()) / 2);
  // 等的时候页面正好跳转会出错，新页面再等一次。
  for (let attempt = 0; attempt < 2; attempt++)
    if ((await within(inPage(cdp, DRAWN), until - performance.now())) === true) return;
  if ((await within(inPage(cdp, DRAWN_YET), ASK_LIMIT_MS)) === false)
    throw failed(
      "The page has not drawn a frame yet and would drop key presses, so nothing was typed. Try again, or ask the user to show the tab.",
    );
};
