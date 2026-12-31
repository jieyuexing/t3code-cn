// oxlint-disable effecttsgo/global-timers -- Playwright 的 CDP 会话在 Effect 之外运行。
import type {
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationSnapshotPixels,
} from "@t3tools/contracts/previewAutomation";
import type { CDPSession, Page } from "playwright-core";

import {
  captureViewport,
  MAX_SCREENSHOT_WIDTH,
  pngSize,
  readPageMetrics,
  ServerBrowserOperationError,
  shrinkPng,
} from "./ServerBrowserPage.ts";

const DRAW_LIMIT_MS = 1_000;
const ASK_LIMIT_MS = 300;
const MEASURE_LIMIT_MS = 1_000;
const CAPTURE_LIMIT_MS = 3_000;
/** 留给推流恢复，免得整次快照超过 MCP 的时限。 */
const RESUME_RESERVE_MS = 2_500;
/** 纯色图允许的杂点数；一两个字的页面都远不止这么多。 */
const STRAY_PIXELS = 16;
/** 三个通道都不超过它就算黑；常见深色主题的底色至少是 10。 */
const BLACK_LEVEL = 8;
/** 几乎全黑：亮起来的像素不到总数的万分之五。 */
const LIT_SHARE = 0.0005;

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

/** 发键之前就画过的页面有绘制记录，藏起来也查得到；整页空白的没有记录，就等两帧。 */
const PAINTED = `performance.getEntriesByType("paint").length > 0`;
const DRAWN = `() => ${PAINTED} || (globalThis.t3Drawing ??= new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(globalThis.t3Drawn = true)));
}))`;
const DRAWN_YET = `() => ${PAINTED} || globalThis.t3Drawn === true`;

/**
 * 后台桌面标签刚打开、一帧都没画过时，Chromium 会丢掉按键却照样回应，所以发键前先等它画出来。
 * 确定没画出来就报错；页面正忙问不出来时照旧发，按键会排队。无头标签不丢键，不用等。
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

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Tab {
  readonly page: Page;
  readonly cdp: CDPSession;
}

type View = Awaited<ReturnType<typeof readPageMetrics>>;

/** 每个 Agent 在这个标签里最后看到的截图多大，以及当时的页面；截图时页面在变就没有 `view`。 */
const pictures = new WeakMap<
  Page,
  Map<string, { readonly image: Size; readonly view: View | null }>
>();

const viewOf = (cdp: CDPSession) => within(readPageMetrics(cdp), MEASURE_LIMIT_MS);
const show = (size: Size) => `${size.width}x${size.height}`;

/** 双指放大后，图和 CSS 坐标不再是一个比例。 */
const pinched = ({ scale, offsetX, offsetY }: View) =>
  Math.abs(scale - 1) > 0.001 || Math.abs(offsetX) >= 1 || Math.abs(offsetY) >= 1;

/** 截图以后页面变了什么，尽力而为：容器自己滚动、内容自己更新、悬停才引发的滚动都看不出来。 */
const whatChanged = (then: View, now: View) => {
  if (pinched(then) || pinched(now)) return "is pinch-zoomed";
  if (then.document !== now.document) return "navigated";
  if (then.ratio !== now.ratio) return `changed pixel ratio from ${then.ratio} to ${now.ratio}`;
  if (then.width !== now.width || then.height !== now.height)
    return `was resized from ${show(then)} to ${show(now)}`;
  if (Math.abs(then.pageX - now.pageX) >= 1 || Math.abs(then.pageY - now.pageY) >= 1)
    return "scrolled";
  return null;
};

export const forgetPicture = (page: Page, agent: string) => pictures.get(page)?.delete(agent);

/** 记下 Agent 看到的截图有多大，以及截图时的页面。 */
export const rememberPicture = async <A extends { readonly screenshot: Size }>(
  { page, cdp }: Tab,
  agent: string,
  take: () => Promise<A>,
) => {
  forgetPicture(page, agent);
  const before = await viewOf(cdp);
  const snapshot = await take();
  const after = await viewOf(cdp);
  const { width, height } = snapshot.screenshot;
  if (width > 0) {
    const seen = pictures.get(page) ?? new Map();
    pictures.set(page, seen);
    const still = before && after && (pinched(after) || !whatChanged(before, after));
    seen.set(agent, { image: { width, height }, view: still ? after : null });
  }
  return snapshot;
};

const RETAKE = "Call preview_snapshot with includeImage=true and read the point off the new image.";

export const toCssPoint = async <A extends object>({ page, cdp }: Tab, agent: string, input: A) => {
  const { coordinateSpace, x, y } = input as {
    readonly coordinateSpace?: string;
    readonly x: number;
    readonly y: number;
  };
  if (coordinateSpace !== "screenshot") return input;
  const picture = pictures.get(page)?.get(agent);
  if (!picture)
    throw failed(
      "You have no screenshot of this page to read coordinates from; one taken with save=true does not count. Call preview_snapshot with includeImage=true only.",
    );
  const { image, view } = picture;
  if (x < 0 || y < 0 || x >= image.width || y >= image.height)
    throw failed(`(${x}, ${y}) is outside your last screenshot, which is ${show(image)}.`);
  const now = await viewOf(cdp);
  if (!now || !view)
    throw failed(`The page was changing while its size was read, so nothing was done. ${RETAKE}`);
  const change = whatChanged(view, now);
  if (change === "is pinch-zoomed")
    throw failed(
      "The page is pinch-zoomed, where screenshot coordinates do not work, so nothing was done. Use a locator.",
    );
  if (change)
    throw failed(`The page ${change} since your last screenshot, so nothing was done. ${RETAKE}`);
  return { ...input, x: (x * view.width) / image.width, y: (y * view.height) / image.height };
};

type Snapshot =
  | PreviewAutomationSnapshot
  | PreviewAutomationSnapshotMetadata
  | PreviewAutomationSnapshotPixels;

const NO_PICTURE = { width: 0, height: 0 };
/** 浏览器没画出画面时，快照照样返回文字。 */
export const NO_FRAME = {
  screenshot: NO_PICTURE,
  screenshotNote:
    "There is no screenshot: the browser produced no frame. The page text is current. For a desktop tab, show or restore the T3 Code window and try again.",
};
export const withoutFrame = (cause: unknown) => {
  if (cause instanceof Error && cause.message.includes("not producing screenshot frames"))
    return { data: "", full: undefined };
  throw cause;
};

/** 用一段不改 DOM 的动画让整页失效，逼合成器重画，再等它画完。 */
const REDRAW = `() => new Promise((resolve) => {
  const frames = (left, done) =>
    left > 0 ? requestAnimationFrame(() => frames(left - 1, done)) : done();
  const dirty = document.documentElement.animate([{ opacity: 0.999 }, { opacity: 0.998 }], 1000);
  frames(2, () => { dirty.cancel(); frames(2, () => resolve(true)); });
})`;

/**
 * 数两样东西：与占多数的颜色不同的像素（只容许差 1，浅色文字也算画出来了），和不黑的像素。
 * 占多数的颜色用两两抵消找，一个杂点落在哪里都不影响。
 */
const INSPECT = `async (encoded, black) => {
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  const pixels = new Uint32Array(data.buffer);
  let common = 0;
  let lead = 0;
  for (const pixel of pixels) {
    if (lead === 0) common = pixel;
    lead += pixel === common ? 1 : -1;
  }
  const at = pixels.indexOf(common) * 4;
  let stray = 0;
  let lit = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(data[i] - data[at]) > 1 || Math.abs(data[i + 1] - data[at + 1]) > 1 ||
        Math.abs(data[i + 2] - data[at + 2]) > 1) stray++;
    if (Math.max(data[i], data[i + 1], data[i + 2]) > black) lit++;
  }
  return { stray, litShare: lit / pixels.length };
}`;

/** 可见区域里有没有该画出来的东西。画布、视频、图片和内嵌页读不到内容，只能说不确定。 */
const VISIBLE_CONTENT = `() => {
  const onScreen = (rect) => rect.width > 0 && rect.height > 0 && rect.right > 0 &&
    rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
  const shows = (element, rect) => {
    if (!onScreen(rect) || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const x = Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
    const y = Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
    const top = element.getRootNode().elementFromPoint(x, y);
    return top === null || element.contains(top) || top.contains(element);
  };
  let opaque = false;
  let seen = 0;
  const walk = (root) => {
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (++seen > 20000) return "unknown";
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.data.trim() || !node.parentElement) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (shows(node.parentElement, range.getBoundingClientRect())) return "content";
        continue;
      }
      if (node.shadowRoot) {
        const inner = walk(node.shadowRoot);
        if (inner === "content") return inner;
        if (inner === "unknown") opaque = true;
      }
      const name = node.localName;
      if (/^(input|select|textarea|button|progress|meter)$/.test(name)) {
        if (node.type !== "hidden" && shows(node, node.getBoundingClientRect())) return "content";
      } else if (/^(canvas|video|img|svg|iframe|frame|object|embed)$/.test(name)) {
        if (shows(node, node.getBoundingClientRect())) opaque = true;
      } else if (getComputedStyle(node).backgroundImage !== "none") {
        if (shows(node, node.getBoundingClientRect())) opaque = true;
      }
    }
    return opaque ? "unknown" : "blank";
  };
  return walk(document);
}`;

const lookAt = async (cdp: CDPSession, data: string, limitMs: number) => {
  const seen = (await within(inPage(cdp, INSPECT, [data, BLACK_LEVEL]), limitMs)) as {
    readonly stray: number;
    readonly litShare: number;
  } | null;
  if (!seen) return "unchecked";
  if (seen.stray <= STRAY_PIXELS) return "flat";
  return seen.litShare < LIT_SHARE ? "black" : "drawn";
};

/**
 * 纯色、近黑或没截到的图，重画后再截一次，按第二张判断。确定是坏图就丢掉，
 * 说不准的附上警告；页面文字都照常返回。
 */
export const checkPicture = async (
  cdp: CDPSession,
  snapshot: Snapshot,
  { full, deadlineMs }: { readonly full: boolean; readonly deadlineMs: number },
): Promise<Snapshot> => {
  const left = (limitMs: number) =>
    Math.min(limitMs, deadlineMs - RESUME_RESERVE_MS - performance.now());
  const look = async (picture: Snapshot) =>
    "data" in picture.screenshot
      ? lookAt(cdp, picture.screenshot.data, left(DRAW_LIMIT_MS))
      : "missing";
  const retake = async (): Promise<Snapshot | null> => {
    await within(inPage(cdp, REDRAW), left(DRAW_LIMIT_MS));
    const png = await captureViewport(cdp, { format: "png", timeoutMs: left(CAPTURE_LIMIT_MS) });
    const scale = Math.min(1, MAX_SCREENSHOT_WIDTH / pngSize(png).width);
    const data = scale < 1 ? await shrinkPng(cdp, png, scale) : png;
    const { screenshotNote: _note, ...rest } = snapshot;
    return {
      ...rest,
      screenshot: { mimeType: "image/png", data, ...pngSize(data) },
      ...(full && scale < 1 ? { fullScreenshot: { data: png, ...pngSize(png) } } : {}),
    };
  };

  let picture = snapshot;
  let looks = await look(picture);
  if (looks === "drawn") return picture;
  const suspect = looks !== "unchecked";
  const again =
    suspect && left(CAPTURE_LIMIT_MS) > 0
      ? await within(retake(), left(DRAW_LIMIT_MS + CAPTURE_LIMIT_MS))
      : null;
  if (again) {
    picture = again;
    looks = await look(picture);
  }
  if (looks === "drawn" || looks === "missing") return picture;
  if (looks === "unchecked")
    return {
      ...picture,
      screenshotNote: suspect
        ? "WARNING: the first capture was blank or almost black, and this one could not be checked. Do not trust it."
        : "The image was not checked for a blank frame.",
    };
  if (looks === "black")
    return {
      ...picture,
      screenshotNote:
        "WARNING: the image is almost entirely black, so the page may not have been captured. Trust it only if you expect a black page with very little on it.",
    };
  const content = await within(inPage(cdp, VISIBLE_CONTENT), left(DRAW_LIMIT_MS));
  if (content === "blank")
    return {
      ...picture,
      screenshotNote: "The page itself is blank: it shows one flat colour and nothing else.",
    };
  if (content !== "content")
    return {
      ...picture,
      screenshotNote:
        "WARNING: the image is one flat colour and the page has a canvas, video, image or frame that may not have been captured. Do not trust it.",
    };
  const { fullScreenshot: _full, ...rest } = picture as PreviewAutomationSnapshot;
  return {
    ...rest,
    screenshot: NO_PICTURE,
    screenshotNote:
      "The screenshot was dropped: it came back as one flat colour although the page shows content.",
  };
};
