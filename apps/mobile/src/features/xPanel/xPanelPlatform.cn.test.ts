import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { IOS_LONG_PRESS_SCRIPT } from "./pageScripts.cn";
import { xPanelWebViewProps } from "./xPanelPlatform.cn";

type Listener = (event: unknown) => void;

/** 只搭长按脚本用到的 DOM：一个链接目标，`handled` 表示页面脚本接住了长按菜单。 */
function openPage(handled: boolean) {
  const listeners = new Map<string, Listener>();
  const document = {
    head: { appendChild: vi.fn() },
    createElement: () => ({ textContent: "" }),
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  };
  const window: Record<string, unknown> = {};
  window.top = window;
  class MouseEvent {
    readonly type: string;
    constructor(type: string) {
      this.type = type;
    }
  }
  new Function("window", "document", "MouseEvent", IOS_LONG_PRESS_SCRIPT)(
    window,
    document,
    MouseEvent,
  );
  const dispatchEvent = vi.fn(() => !handled);
  const target = { closest: () => ({}), dispatchEvent };
  const touch = (type: string, clientY = 0, node: unknown = target) => {
    const preventDefault = vi.fn();
    listeners.get(type)?.({ target: node, touches: [{ clientX: 0, clientY }], preventDefault });
    return preventDefault;
  };
  return { target, touch, dispatchEvent };
}

describe("iOS 内置浏览器", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("按住链接不动才派发长按菜单，菜单接住后吞掉随后的点击", () => {
    vi.useFakeTimers();
    const page = openPage(true);
    page.touch("touchstart");
    vi.advanceTimersByTime(499);
    expect(page.dispatchEvent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(page.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "contextmenu" }),
    );
    expect(page.touch("touchend")).toHaveBeenCalled();
  });

  it("点按、滚动和没人接的长按都照常点击", () => {
    vi.useFakeTimers();
    const tap = openPage(true);
    tap.touch("touchstart");
    expect(tap.touch("touchend")).not.toHaveBeenCalled();
    tap.touch("touchstart");
    tap.touch("touchmove", 40);
    vi.advanceTimersByTime(1000);
    expect(tap.dispatchEvent).not.toHaveBeenCalled();

    const unhandled = openPage(false);
    unhandled.touch("touchstart");
    vi.advanceTimersByTime(500);
    expect(unhandled.touch("touchend")).not.toHaveBeenCalled();
  });

  it("手指落在链接文字上时按所在元素处理", () => {
    vi.useFakeTimers();
    const page = openPage(true);
    page.touch("touchstart", 0, { nodeType: 3, parentElement: page.target });
    vi.advanceTimersByTime(500);
    expect(page.dispatchEvent).toHaveBeenCalled();
  });

  it("摄像头和麦克风交给系统按网站询问，不默认放行", () => {
    for (const desktop of [false, true]) {
      const props = xPanelWebViewProps({ desktop, mobileUserAgent: null, isPad: true });
      expect(props.mediaCapturePermissionGrantType).toBe("prompt");
    }
  });

  it("手机版传补了 Safari 标记的默认 UA，桌面版不换 UA", () => {
    const props = (desktop: boolean, isPad: boolean) =>
      xPanelWebViewProps({ desktop, mobileUserAgent: null, isPad });
    const suffix =
      "like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1";
    expect(props(false, true).userAgent).toBe(`Mozilla/5.0 (iPad; CPU OS 18_7 ${suffix}`);
    expect(props(false, false).userAgent).toBe(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 ${suffix}`);
    expect(props(true, true)).not.toHaveProperty("userAgent");
  });
});
