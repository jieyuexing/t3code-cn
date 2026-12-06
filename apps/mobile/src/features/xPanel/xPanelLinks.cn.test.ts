import { describe, expect, it } from "vite-plus/test";
import { xPanelAllowsLoad, xPanelNewWindowAction } from "./xPanelLinks.cn";

describe("X 面板链接", () => {
  it("网页地址放行，拉起客户端的地址拦下", () => {
    expect(xPanelAllowsLoad("https://x.com/i/flow/login")).toBe(true);
    expect(xPanelAllowsLoad("https://client-api.arkoselabs.com/fc/gc/")).toBe(true);
    expect(xPanelAllowsLoad("about:blank")).toBe(true);
    expect(xPanelAllowsLoad("twitter://user?screen_name=x")).toBe(false);
    expect(xPanelAllowsLoad("intent://x.com/home#Intent;scheme=https;end")).toBe(false);
    expect(xPanelAllowsLoad("not a url")).toBe(false);
  });

  it("新窗口里 X 自己的留在面板，站外交给系统浏览器", () => {
    expect(xPanelNewWindowAction("https://x.com/someone/status/1")).toBe("panel");
    expect(xPanelNewWindowAction("https://mobile.twitter.com/home")).toBe("panel");
    expect(xPanelNewWindowAction("https://t.co/abc")).toBe("external");
    expect(xPanelNewWindowAction("https://notx.com/")).toBe("external");
    expect(xPanelNewWindowAction("twitter://home")).toBe("ignore");
  });
});
