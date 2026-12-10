import { describe, expect, it } from "vite-plus/test";
import { resolveBrowserAddress, xPanelAllowsLoad, xPanelNewWindowAction } from "./xPanelLinks.cn";

describe("浏览器面板链接", () => {
  it("网页地址放行，拉起客户端的地址拦下", () => {
    expect(xPanelAllowsLoad("https://x.com/i/flow/login")).toBe(true);
    expect(xPanelAllowsLoad("https://client-api.arkoselabs.com/fc/gc/")).toBe(true);
    expect(xPanelAllowsLoad("about:blank")).toBe(true);
    expect(xPanelAllowsLoad("twitter://user?screen_name=x")).toBe(false);
    expect(xPanelAllowsLoad("intent://x.com/home#Intent;scheme=https;end")).toBe(false);
    expect(xPanelAllowsLoad("not a url")).toBe(false);
  });

  it("新窗口里的网页在面板开新标签，非网页地址丢掉", () => {
    expect(xPanelNewWindowAction("https://x.com/someone/status/1")).toBe("tab");
    expect(xPanelNewWindowAction("https://t.co/abc")).toBe("tab");
    expect(xPanelNewWindowAction("twitter://home")).toBe("ignore");
  });

  it("地址栏补全网址，其余去搜索", () => {
    expect(resolveBrowserAddress("github.com/pingdotgg")).toBe("https://github.com/pingdotgg");
    expect(resolveBrowserAddress("https://x.com/home")).toBe("https://x.com/home");
    expect(resolveBrowserAddress("react native webview")).toBe(
      "https://duckduckgo.com/?q=react%20native%20webview",
    );
    expect(resolveBrowserAddress("  ")).toBeNull();
    expect(resolveBrowserAddress("javascript:alert(1)")).toBeNull();
  });
});
