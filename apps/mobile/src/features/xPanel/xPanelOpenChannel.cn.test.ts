import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { isXPanelHidden } from "./xPanelNavigation.cn";
import {
  clearXPanelReturnHandler,
  consumePendingXPanelUrl,
  hasXPanelReturnHandler,
  isAuthWebUrl,
  openInXPanel,
  peekPendingXPanelUrl,
  registerXPanelNavigator,
  resetXPanelOpenChannelForTests,
  returnFromXPanel,
  setXPanelReturnHandler,
  subscribeXPanelOpen,
  subscribeXPanelReturn,
  takePendingXPanelUrl,
} from "./xPanelOpenChannel.cn";

afterEach(() => {
  resetXPanelOpenChannelForTests();
});

describe("内置浏览器外部打开通道", () => {
  it("仅在可用平台拦截普通 http(s) 链接，非 http(s) 与无导航器都回退系统", () => {
    const navigate = vi.fn(() => true);
    expect(openInXPanel("https://example.com", true)).toBe(false);

    registerXPanelNavigator(navigate);
    expect(openInXPanel("https://example.com", false)).toBe(false);
    expect(openInXPanel("mailto:a@example.com", true)).toBe(false);
    expect(openInXPanel("tel:+8610086", true)).toBe(false);
    expect(openInXPanel("sms:10086", true)).toBe(false);
    expect(openInXPanel("intent://x#Intent;scheme=https;end", true)).toBe(false);
    expect(openInXPanel("not a url", true)).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("未挂载时先入队，peek 不清空，consume 只清对应请求且不误删新请求", () => {
    const navigate = vi.fn(() => true);
    registerXPanelNavigator(navigate);

    expect(openInXPanel("https://first.example/a", true)).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);

    const first = peekPendingXPanelUrl();
    expect(first?.url).toBe("https://first.example/a");
    // 模拟 StrictMode 双调初始化：重复 peek 仍能看到同一条请求。
    expect(peekPendingXPanelUrl()).toEqual(first);

    // 渲染与 effect 之间又来了第二条请求，旧 id 的 consume 不能删掉它。
    expect(openInXPanel("HTTP://second.example/b", true)).toBe(true);
    consumePendingXPanelUrl(first!.id);
    expect(takePendingXPanelUrl()).toBe("HTTP://second.example/b");
    expect(takePendingXPanelUrl()).toBeNull();
  });

  it("已挂载时先切 tab 再同步通知监听器，不残留 pending", () => {
    const events: string[] = [];
    registerXPanelNavigator(() => {
      events.push("navigate");
      return true;
    });
    const unsubscribe = subscribeXPanelOpen((url) => events.push(`open:${url}`));

    expect(openInXPanel("https://example.com/post", true)).toBe(true);
    expect(events).toEqual(["navigate", "open:https://example.com/post"]);
    expect(peekPendingXPanelUrl()).toBeNull();

    unsubscribe();
    expect(openInXPanel("https://example.com/later", true)).toBe(true);
    expect(events).toEqual(["navigate", "open:https://example.com/post", "navigate"]);
    expect(takePendingXPanelUrl()).toBe("https://example.com/later");
  });

  it("导航器返回 false（例如浏览器 tab 被隐藏）时回退且不通知监听器、不留 pending", () => {
    const listener = vi.fn();
    registerXPanelNavigator(() => false);

    expect(openInXPanel("https://example.com/hidden-cold", true)).toBe(false);
    expect(peekPendingXPanelUrl()).toBeNull();

    subscribeXPanelOpen(listener);
    expect(openInXPanel("https://example.com/hidden-mounted", true)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(peekPendingXPanelUrl()).toBeNull();
  });

  it("注销旧导航器不会误清已替换的新导航器", () => {
    const firstNav = vi.fn(() => true);
    const secondNav = vi.fn(() => true);
    const unregisterFirst = registerXPanelNavigator(firstNav);
    registerXPanelNavigator(secondNav);
    unregisterFirst();

    expect(openInXPanel("https://example.com", true)).toBe(true);
    expect(firstNav).not.toHaveBeenCalled();
    expect(secondNav).toHaveBeenCalledTimes(1);
  });

  it("isXPanelHidden 只在平台不可用或用户显式隐藏 x 时返回 true", () => {
    expect(isXPanelHidden(undefined, true)).toBe(false);
    expect(isXPanelHidden([], true)).toBe(false);
    expect(isXPanelHidden(["pullRequests", "issues"], true)).toBe(false);
    expect(isXPanelHidden(["x"], true)).toBe(true);
    expect(isXPanelHidden(undefined, false)).toBe(true);
  });

  it("登录与 OAuth 认证链接绕过内置浏览器回退系统，普通链接照常进内置浏览器", () => {
    const navigate = vi.fn(() => true);
    registerXPanelNavigator(navigate);

    for (const authUrl of [
      "https://accounts.google.com/o/oauth2/v2/auth?client_id=1",
      "https://github.com/login/device",
      "https://github.com/login/oauth/authorize?client_id=1",
      "https://claude.ai/oauth/authorize?state=abc",
      "https://auth.openai.com/u/login",
      "https://tenant.auth0.com/authorize?scope=openid",
      "https://corp.okta.com/oauth2/v1/authorize",
    ]) {
      expect(isAuthWebUrl(authUrl)).toBe(true);
      expect(openInXPanel(authUrl, true)).toBe(false);
    }
    expect(navigate).not.toHaveBeenCalled();

    for (const normalUrl of [
      "https://x.com/theo/status/123456",
      "https://github.com/pingdotgg/t3code/pull/1",
      "https://example.com/blog/oauth-guide",
    ]) {
      expect(isAuthWebUrl(normalUrl)).toBe(false);
      expect(openInXPanel(normalUrl, true)).toBe(true);
    }
    expect(navigate).toHaveBeenCalledTimes(3);
  });

  it("一次性返回原页面回调执行一次后自动清空，可手动清除", () => {
    expect(hasXPanelReturnHandler()).toBe(false);
    expect(returnFromXPanel()).toBe(false);

    const goBack = vi.fn(() => true);
    setXPanelReturnHandler(goBack);
    expect(hasXPanelReturnHandler()).toBe(true);
    expect(returnFromXPanel()).toBe(true);
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(hasXPanelReturnHandler()).toBe(false);
    expect(returnFromXPanel()).toBe(false);

    setXPanelReturnHandler(goBack);
    clearXPanelReturnHandler();
    expect(hasXPanelReturnHandler()).toBe(false);
    expect(returnFromXPanel()).toBe(false);

    // iOS 工具栏后退键靠订阅点亮和熄灭。
    const seen: boolean[] = [];
    const unsubscribe = subscribeXPanelReturn(() => seen.push(hasXPanelReturnHandler()));
    setXPanelReturnHandler(goBack);
    returnFromXPanel();
    unsubscribe();
    setXPanelReturnHandler(goBack);
    expect(seen).toEqual([true, false]);
  });
});
