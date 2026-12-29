import { mSource } from "gt-react-native";
import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import {
  BRIDGE_SENTINEL,
  DOWNLOAD_GRANTS,
  OPEN_TAB_GRANTS,
  buildInjectionBundle,
  compilePatterns,
  defaultEnabled,
  describeSync,
  diffLibrary,
  gmAllowed,
  parseUserscriptList,
  patternsMatch,
  versionLabel,
  xhrAllowed,
  type UserscriptMeta,
} from "./userscripts.cn";

const meta = (overrides: Partial<UserscriptMeta> = {}): UserscriptMeta => ({
  id: "demo",
  fileName: "demo.user.js",
  name: "Demo",
  version: "1.0",
  description: null,
  matches: ["https://x.com/*"],
  includes: [],
  excludes: [],
  grants: ["GM_getValue", "GM_setValue", "GM_registerMenuCommand", "GM_xmlhttpRequest"],
  runAt: "document-start",
  sha256: "abc",
  bytes: 1000,
  ...overrides,
});

const matches = (m: Partial<UserscriptMeta>, url: string) =>
  patternsMatch(compilePatterns(meta(m)), url);

describe("脚本元数据", () => {
  it("只收字段齐全、id 安全的条目，缺省值补齐", () => {
    const list = parseUserscriptList({
      status: "ok",
      scripts: [
        {
          id: "x-native-translator",
          fileName: "x-native-translator.user.js",
          sha256: "s",
          bytes: 9,
        },
        { id: "../evil", fileName: "e.user.js", sha256: "s", bytes: 1 },
        { id: "nobytes", fileName: "n.user.js", sha256: "s" },
      ],
    });
    expect(list?.map((item) => [item.id, item.name, item.matches, item.includes])).toEqual([
      ["x-native-translator", "x-native-translator", [], []],
    ]);
    expect(parseUserscriptList({ status: "error" })).toBeNull();
  });

  it("超过 512 KiB 的重型脚本默认关", () => {
    expect(defaultEnabled({ bytes: 164_747 })).toBe(true);
    expect(defaultEnabled({ bytes: 512 * 1024 })).toBe(true);
    expect(defaultEnabled({ bytes: 3_187_577 })).toBe(false);
  });
});

describe("@match / @exclude", () => {
  it("按 scheme、主机通配与路径匹配", () => {
    expect(matches({}, "https://x.com/home")).toBe(true);
    expect(matches({}, "https://x.com")).toBe(false);
    expect(matches({}, "http://x.com/home")).toBe(false);
    expect(matches({}, "https://evilx.com/home")).toBe(false);
    expect(matches({}, "https://x.com.evil.org/")).toBe(false);
    expect(matches({ matches: ["*://*.example.com/a/*"] }, "http://example.com/a/b")).toBe(true);
    expect(matches({ matches: ["*://*.example.com/a/*"] }, "https://m.example.com/a/")).toBe(true);
    expect(matches({ matches: ["*://*.example.com/a/*"] }, "https://example.com/b")).toBe(false);
    expect(matches({ matches: ["*://*/*"] }, "https://any.site/path?q=1")).toBe(true);
    expect(matches({ matches: ["<all_urls>"] }, "https://any.site/")).toBe(true);
    expect(matches({ matches: ["not a pattern"] }, "https://x.com/")).toBe(false);
  });

  it("@include 按通配与正则写法匹配，排除项照样生效", () => {
    const m = {
      matches: [],
      includes: ["http*://*.v2ex.com/*", "/^https:\\/\\/v2ex\\.com\\/t\\//"],
      excludes: ["*://*.v2ex.com/settings*"],
    };
    expect(matches(m, "https://www.v2ex.com/t/1")).toBe(true);
    expect(matches(m, "https://v2ex.com/t/2")).toBe(true);
    expect(matches(m, "https://www.v2ex.com/settings/x")).toBe(false);
    expect(matches(m, "https://example.com/")).toBe(false);
  });

  it("排除项既认 match 写法也认通配与正则写法", () => {
    const m = {
      matches: ["*://*/*"],
      excludes: ["https://x.com/*", "*://*.bank.com/*", "/\\.pdf$/"],
    };
    expect(matches(m, "https://x.com/home")).toBe(false);
    expect(matches(m, "https://www.bank.com/login")).toBe(false);
    expect(matches(m, "https://docs.site/a.pdf")).toBe(false);
    expect(matches(m, "https://docs.site/a.html")).toBe(true);
  });
});

describe("脚本库同步差异", () => {
  const old = meta({ id: "kiss", name: "KISS", version: "2.1", sha256: "1111111aaaa" });
  it("版本显示带号与内容摘要，同号不同内容也能分辨", () => {
    expect(versionLabel(old)).toBe("v2.1·1111111");
    expect(versionLabel(meta({ version: null, sha256: "abcdefghij" }))).toBe("v?·abcdefg");
  });

  it("新增、升级、移除分别列出，没变化就说已是最新", () => {
    const next = meta({ id: "kiss", name: "KISS", version: "2.2", sha256: "2222222bbbb" });
    const added = meta({ id: "dub", name: "Dub", version: "1", sha256: "3333333cccc" });
    const changes = diffLibrary(
      [old, meta({ id: "gone", name: "Gone", sha256: "4444444dddd" })],
      [next, added],
    );
    expect(changes.map((change) => change.kind)).toEqual(["updated", "added", "removed"]);
    expect(describeSync(changes, 2, 0, mSource)).toBe(
      "KISS v2.1·1111111 → v2.2·2222222; Added Dub v1·3333333; Removed Gone",
    );
    expect(diffLibrary([old], [old])).toEqual([]);
    expect(describeSync([], 1, 0, mSource)).toBe("Up to date (1 script)");
    expect(describeSync([], 1, 2, mSource)).toContain("2 scripts failed to download");
  });
});

describe("GM_xmlhttpRequest 放行", () => {
  const base = {
    meta: meta(),
    pageUrl: "https://x.com/home",
    requestUrl: "https://api.example.com/v1",
    token: "t",
    expectedToken: "t",
  };
  it("只放行带对 token、声明了权限且命中当前页的脚本", () => {
    expect(xhrAllowed(base)).toBe(true);
    expect(xhrAllowed({ ...base, token: "forged" })).toBe(false);
    expect(xhrAllowed({ ...base, meta: undefined })).toBe(false);
    expect(xhrAllowed({ ...base, meta: meta({ grants: ["GM_getValue"] }) })).toBe(false);
    expect(xhrAllowed({ ...base, pageUrl: "https://other.site/" })).toBe(false);
    expect(xhrAllowed({ ...base, requestUrl: "file:///etc/passwd" })).toBe(false);
  });

  it("开标签、下载等也各自要声明对应权限", () => {
    const scoped = { ...base, meta: meta({ grants: ["GM_openInTab"] }) };
    expect(gmAllowed(scoped, OPEN_TAB_GRANTS)).toBe(true);
    expect(gmAllowed(scoped, DOWNLOAD_GRANTS)).toBe(false);
    expect(gmAllowed({ ...scoped, token: "forged" }, OPEN_TAB_GRANTS)).toBe(false);
    expect(
      gmAllowed(
        { ...base, meta: meta({ matches: [], includes: ["*x.com*"], grants: ["GM.download"] }) },
        DOWNLOAD_GRANTS,
      ),
    ).toBe(true);
  });
});

function runBundle(bundle: string, href: string) {
  const posted: Array<Record<string, unknown>> = [];
  const listeners: Array<() => void> = [];
  const head = {
    children: [] as unknown[],
    appendChild: (node: unknown) => head.children.push(node),
  };
  const window: Record<string, unknown> = {
    URL,
    location: { href },
    ReactNativeWebView: { postMessage: (data: string) => posted.push(JSON.parse(data)) },
    document: {
      readyState: "loading",
      documentElement: {},
      head,
      createElement: () => ({ textContent: "" }),
      addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    },
    console: {
      error: (...args: unknown[]) => posted.push({ type: "console-error", args: String(args) }),
    },
  };
  window.window = window;
  window.top = window;
  const context = NodeVM.createContext(window);
  NodeVM.runInContext(bundle, context);
  return { window, posted, ready: () => listeners.forEach((fn) => fn()), context };
}

describe("注入包", () => {
  const source = `
GM_registerMenuCommand("⚙️ 设置", function(){ window.menuRan = (window.menuRan||0) + 1; });
window.seen = GM_getValue("cfg", "default");
GM_addValueChangeListener("cfg", function(k, o, n, remote){ window.changed = [k, o, n, remote]; });
GM_setValue("cfg", {auto: true});
window.listed = GM_listValues();
window.bridge = globalThis.__T3_CN_BRIDGE_URL__;
window.hasUnsafe = unsafeWindow === window;
GM_xmlhttpRequest({ url: "https://api.example.com/v1", method: "POST", data: {a: 1},
  responseType: "json", onload: function(r){ window.loaded = [r.status, r.response]; } });
`;
  const bundle = buildInjectionBundle(
    [
      { meta: meta(), source, values: { cfg: "saved" } },
      {
        meta: meta({ id: "broken", name: "Broken" }),
        source: "throw new Error('boom');",
        values: {},
      },
      {
        meta: meta({ id: "other", matches: ["https://other.site/*"] }),
        source: "window.otherRan = 1;",
        values: {},
      },
    ],
    "secret-token",
  );

  it("在命中页面跑脚本，GM 存值、菜单、请求都经 postMessage 回传", () => {
    const { window, posted, context } = runBundle(bundle, "https://x.com/home");
    expect(window.seen).toBe("saved");
    expect(window.changed).toEqual(["cfg", "saved", { auto: true }, false]);
    expect(window.listed).toEqual(["cfg"]);
    expect(window.bridge).toBe(BRIDGE_SENTINEL);
    expect(window.hasUnsafe).toBe(true);
    expect(window.otherRan).toBeUndefined();
    expect(posted.find((m) => m.type === "gm-set")).toMatchObject({
      __t3cn: 1,
      scriptId: "demo",
      token: "secret-token",
      key: "cfg",
      value: { auto: true },
    });
    const menu = posted.find((m) => m.type === "gm-menu") as { commands: Array<{ id: string }> };
    expect(menu).toMatchObject({ scriptId: "demo", commands: [{ name: "⚙️ 设置" }] });
    const xhr = posted.find((m) => m.type === "gm-xhr") as { requestId: string; token: string };
    expect(xhr).toMatchObject({
      scriptId: "demo",
      token: "secret-token",
      details: { method: "POST", url: "https://api.example.com/v1", data: '{"a":1}' },
    });
    expect(
      posted.some((m) => m.type === "console-error" && String(m.args).includes("Broken")),
    ).toBe(true);

    NodeVM.runInContext(
      `window.__t3cnGm.xhr(${JSON.stringify(xhr.requestId)},{status:200,responseText:'{"ok":true}'});` +
        `window.__t3cnGm.menu("demo",${JSON.stringify(menu.commands[0]!.id)});`,
      context,
    );
    expect(window.loaded).toEqual([200, { ok: true }]);
    expect(window.menuRan).toBe(1);
  });

  it("同一页只注入一次，未命中的页面不跑脚本", () => {
    const hit = runBundle(bundle, "https://x.com/home");
    const count = hit.posted.length;
    NodeVM.runInContext(bundle, hit.context);
    expect(hit.posted.length).toBe(count);

    const miss = runBundle(bundle, "https://example.com/");
    expect(miss.window.seen).toBeUndefined();
    expect(miss.posted).toEqual([]);
  });

  it("document-end 脚本等 DOMContentLoaded 再跑", () => {
    const late = buildInjectionBundle(
      [{ meta: meta({ runAt: "document-end" }), source: "window.ran = 1;", values: {} }],
      "t",
    );
    const page = runBundle(late, "https://x.com/");
    expect(page.window.ran).toBeUndefined();
    page.ready();
    expect(page.window.ran).toBe(1);
  });

  it("abort() 通知 RN 取消在途请求并触发 onabort，请求结束后再 abort 什么都不发", () => {
    const gm = buildInjectionBundle(
      [
        {
          meta: meta(),
          source: `
window.abortCalls = 0;
window.r1 = GM_xmlhttpRequest({ url: "https://api.example.com/a", onabort: function(){ window.abortCalls += 1; } });
window.r2 = GM_xmlhttpRequest({ url: "https://api.example.com/b", onload: function(){ window.done = 1; } });
`,
          values: {},
        },
      ],
      "t",
    );
    const { window, posted, context } = runBundle(gm, "https://x.com/home");
    const requests = posted.filter((m) => m.type === "gm-xhr") as Array<{ requestId: string }>;
    NodeVM.runInContext("window.r1.abort(); window.r1.abort();", context);
    expect(posted.filter((m) => m.type === "gm-xhr-abort")).toEqual([
      expect.objectContaining({
        scriptId: "demo",
        token: "t",
        requestId: requests[0]!.requestId,
      }),
    ]);
    expect(window.abortCalls).toBe(1);
    NodeVM.runInContext(
      `window.__t3cnGm.xhr(${JSON.stringify(requests[1]!.requestId)},{status:200,responseText:"{}"});window.r2.abort();`,
      context,
    );
    expect(window.done).toBe(1);
    expect(posted.filter((m) => m.type === "gm-xhr-abort")).toHaveLength(1);
  });

  it("开标签、剪贴板、通知、下载经 postMessage 交给 RN，回执触发回调", () => {
    const gm = buildInjectionBundle(
      [
        {
          meta: meta(),
          source: `
GM_openInTab("/i/bookmarks", { active: false });
GM_openInTab("javascript:alert(1)");
GM.openInTab("https://example.com/a");
GM_setClipboard("复制的字");
GM_notification({ text: "完成", title: "脚本", onclick: function(){ window.clicked = 1; } },
  function(){ window.done = 1; });
GM_download({ url: "https://cdn.example.com/a.png", name: "a.png",
  onload: function(){ window.saved = 1; }, onerror: function(e){ window.failed = e.error; } });
GM_download("blob:https://x.com/1", "b.png");
window.resource = GM_getResourceText("css");
`,
          values: {},
        },
      ],
      "t",
    );
    const { window, posted, context } = runBundle(gm, "https://x.com/home");
    expect(posted.filter((m) => m.type === "gm-open")).toEqual([
      expect.objectContaining({ url: "https://x.com/i/bookmarks", background: true, token: "t" }),
      expect.objectContaining({ url: "https://example.com/a", background: false }),
    ]);
    expect(posted.find((m) => m.type === "gm-clipboard")).toMatchObject({ text: "复制的字" });
    const note = posted.find((m) => m.type === "gm-notify") as { notifyId: string };
    expect(note).toMatchObject({ title: "脚本", text: "完成" });
    const downloads = posted.filter((m) => m.type === "gm-download") as Array<{
      requestId: string;
    }>;
    expect(downloads).toEqual([
      expect.objectContaining({ url: "https://cdn.example.com/a.png", name: "a.png" }),
    ]);
    expect(window.resource).toBeNull();
    NodeVM.runInContext(
      `window.__t3cnGm.notify(${JSON.stringify(note.notifyId)},"click");` +
        `window.__t3cnGm.notify(${JSON.stringify(note.notifyId)},"done");` +
        `window.__t3cnGm.download(${JSON.stringify(downloads[0]!.requestId)},{});`,
      context,
    );
    expect([window.clicked, window.done, window.saved]).toEqual([1, 1, 1]);
  });
});
