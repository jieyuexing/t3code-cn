import { describe, expect, it } from "vite-plus/test";
import {
  desktopUserAgent,
  externalLinkAction,
  mediaPermissionSite,
  resolveBrowserAddress,
  xPanelAllowsLoad,
  xPanelNewWindowAction,
} from "./xPanelLinks.cn";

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

  it("邮件、电话、短信交给系统，intent 取网页回退，其余应用地址不处理", () => {
    expect(externalLinkAction("mailto:a@b.c?subject=hi")).toEqual({
      kind: "system",
      url: "mailto:a@b.c?subject=hi",
      label: "邮件",
    });
    expect(externalLinkAction("tel:+8610086")).toMatchObject({ kind: "system", label: "电话" });
    expect(
      externalLinkAction(
        "intent://item/1#Intent;scheme=zhihu;package=com.zhihu.android;S.browser_fallback_url=https%3A%2F%2Fwww.zhihu.com%2Fquestion%2F1;end",
      ),
    ).toEqual({ kind: "web", url: "https://www.zhihu.com/question/1" });
    expect(externalLinkAction("intent://x.com/home#Intent;scheme=https;end")).toEqual({
      kind: "web",
      url: "https://x.com/home",
    });
    expect(
      externalLinkAction(
        "intent://a#Intent;scheme=app;S.browser_fallback_url=javascript%3Aalert(1);end",
      ),
    ).toBeNull();
    expect(externalLinkAction("intent://a#Intent;scheme=app;package=com.app;end")).toBeNull();
    expect(externalLinkAction("twitter://user?screen_name=x")).toBeNull();
    expect(externalLinkAction("https://x.com/")).toBeNull();
  });

  it("摄像头、麦克风按站点问，非网页直接拒", () => {
    expect(
      mediaPermissionSite("https://meet.example.com/r/1", { audio: true, video: true }),
    ).toEqual({
      origin: "https://meet.example.com",
      host: "meet.example.com",
      devices: "摄像头和麦克风",
    });
    expect(mediaPermissionSite("https://a.com/", { audio: true, video: false })?.devices).toBe(
      "麦克风",
    );
    expect(mediaPermissionSite("about:blank", { audio: true, video: false })).toBeNull();
    expect(mediaPermissionSite("data:text/html,x", { audio: false, video: true })).toBeNull();
  });

  it("桌面版 UA 由系统 WebView UA 换掉安卓段与 Mobile，版本号保留", () => {
    expect(
      desktopUserAgent(
        "Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36",
      ),
    ).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36",
    );
    expect(desktopUserAgent(null)).toMatch(
      /^Mozilla\/5\.0 \(X11; Linux x86_64\).* Safari\/537\.36$/,
    );
    expect(desktopUserAgent(null)).not.toMatch(/Mobile|Android|wv/);
    expect(
      desktopUserAgent(
        "Mozilla/5.0 (Linux; Android 14) Evil\r\nX-Injected: 1 Chrome/1 Mobile Safari/1",
      ),
    ).toBe(desktopUserAgent(null));
  });
});
