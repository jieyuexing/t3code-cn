import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import {
  VIDEO_RESUME_CAPTURE_SCRIPT,
  VIDEO_RESUME_SCRIPT,
  VIDEO_RESUME_STORAGE_KEY,
  VIDEO_RESUME_WAKE_SCRIPT,
} from "./videoResume.cn";

interface ListenerEntry {
  readonly fn: (event: Record<string, unknown>) => void;
  readonly capture: boolean;
}

class FakeTarget {
  private readonly listeners = new Map<string, ListenerEntry[]>();

  addEventListener(
    type: string,
    fn: (event: Record<string, unknown>) => void,
    options?: boolean | { capture?: boolean },
  ) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  listenerCount(type: string) {
    return this.listeners.get(type)?.length ?? 0;
  }

  dispatch(type: string, target: unknown = this) {
    const event = { type, target };
    const list = this.listeners.get(type);
    if (!list) return;
    for (const entry of list.slice()) {
      entry.fn(event);
    }
  }
}

interface FakeLink {
  href: string;
  hasTime: boolean;
  quoteBox?: FakeContainer | null;
  closest(selector: string): FakeContainer | null;
  querySelector(selector: string): object | null;
}

interface FakeContainer {
  videos: FakeVideo[];
  links: FakeLink[];
  parent?: FakeContainer | null;
  contains(node: unknown): boolean;
  querySelectorAll(selector: string): unknown[];
  querySelector(selector: string): object | null;
}

interface FakeVideo {
  tagName: "VIDEO";
  currentTime: number;
  duration: number;
  readyState: number;
  paused: boolean;
  ended: boolean;
  playCalls: number;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  style: { display: string; visibility: string; opacity: string };
  article: FakeContainer | null;
  quoteBox: FakeContainer | null;
  isMainYt: boolean;
  seekableEnd: number | null;
  seekable: { readonly length: number; end(index: number): number };
  play(): void;
  getBoundingClientRect(): FakeVideo["rect"];
  closest(selector: string): FakeContainer | null;
}

function makeLink(href: string, hasTime: boolean, quoteBox: FakeContainer | null = null): FakeLink {
  return {
    href,
    hasTime,
    quoteBox,
    closest(selector: string) {
      if (selector.includes("quoteTweet") && quoteBox) return quoteBox;
      return null;
    },
    querySelector(selector: string) {
      return selector === "time" && hasTime ? {} : null;
    },
  };
}

function makeArticle(links: FakeLink[], videos: FakeVideo[] = []): FakeContainer {
  const article: FakeContainer = {
    videos,
    links,
    contains(node: unknown) {
      if (videos.includes(node as FakeVideo)) return true;
      return videos.some((v) => v.quoteBox === node);
    },
    querySelectorAll(selector: string) {
      if (selector === "video") return article.videos;
      if (selector.includes('a[href*="/status/"]')) return article.links;
      return [];
    },
    querySelector(selector: string) {
      if (selector.includes('a[href*="/status/"]')) return article.links[0] ?? null;
      return null;
    },
  };
  return article;
}

function makeQuoteBox(links: FakeLink[]): FakeContainer {
  const box: FakeContainer = {
    videos: [],
    links,
    contains(node: unknown) {
      return box.videos.includes(node as FakeVideo);
    },
    querySelectorAll(selector: string) {
      if (selector.includes('a[href*="/status/"]')) return box.links;
      return [];
    },
    querySelector(selector: string) {
      if (selector.includes('a[href*="/status/"]')) return box.links[0] ?? null;
      return null;
    },
  };
  return box;
}

function makeVideo(opts: Partial<FakeVideo> = {}): FakeVideo {
  const v: FakeVideo = {
    tagName: "VIDEO",
    currentTime: opts.currentTime ?? 0,
    duration: opts.duration ?? 300,
    readyState: opts.readyState ?? 4,
    paused: opts.paused ?? false,
    ended: opts.ended ?? false,
    playCalls: 0,
    rect: opts.rect ?? { left: 0, top: 0, right: 360, bottom: 240, width: 360, height: 240 },
    style: opts.style ?? { display: "block", visibility: "visible", opacity: "1" },
    article: opts.article ?? null,
    quoteBox: opts.quoteBox ?? null,
    isMainYt: opts.isMainYt ?? false,
    seekableEnd: opts.seekableEnd ?? null,
    seekable: {
      get length() {
        return v.seekableEnd === null ? 0 : 1;
      },
      end() {
        return v.seekableEnd ?? v.duration;
      },
    },
    play() {
      v.playCalls += 1;
      v.paused = false;
    },
    getBoundingClientRect() {
      return v.rect;
    },
    closest(selector: string) {
      if (selector === "article") return v.article;
      if (selector.includes("quoteTweet")) return v.quoteBox;
      return null;
    },
  };
  if (v.article && !v.article.videos.includes(v)) v.article.videos.push(v);
  if (v.quoteBox && !v.quoteBox.videos.includes(v)) v.quoteBox.videos.push(v);
  return v;
}

function makeStorage(seed: Record<string, string> = {}, fail = false) {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    map,
    api: {
      getItem(k: string) {
        if (fail) throw new Error("SecurityError");
        return map.get(k) ?? null;
      },
      setItem(k: string, val: string) {
        if (fail) throw new Error("QuotaExceededError");
        map.set(k, val);
      },
      removeItem(k: string) {
        if (fail) throw new Error("SecurityError");
        map.delete(k);
      },
    },
  };
}

function createHarness(opts: {
  url: string;
  videos?: FakeVideo[];
  storage?: ReturnType<typeof makeStorage>;
  adShowing?: boolean;
  startTime?: number;
  width?: number;
  height?: number;
}) {
  let clock = opts.startTime ?? 1_700_000_000_000;
  let currentUrl = opts.url;
  let videos = opts.videos ?? [];
  let adShowing = opts.adShowing ?? false;
  const storage = opts.storage ?? makeStorage();

  const doc = new FakeTarget() as FakeTarget & {
    hidden: boolean;
    querySelectorAll(selector: string): FakeVideo[];
    querySelector(selector: string): unknown;
    getElementById(id: string): unknown;
  };
  doc.hidden = false;
  doc.querySelectorAll = (selector: string) => (selector === "video" ? videos : []);
  doc.querySelector = (selector: string) => {
    if (selector === ".html5-main-video") return videos.find((v) => v.isMainYt) ?? null;
    if (selector === ".html5-video-player") {
      return {
        classList: {
          contains: (cls: string) =>
            adShowing && (cls === "ad-showing" || cls === "ad-interrupting"),
        },
      };
    }
    return null;
  };
  doc.getElementById = (id: string) => {
    if (id === "movie_player") {
      return {
        classList: {
          contains: (cls: string) =>
            adShowing && (cls === "ad-showing" || cls === "ad-interrupting"),
        },
      };
    }
    return null;
  };

  const win = new FakeTarget() as FakeTarget & Record<string, unknown>;
  win.top = win;
  win.innerWidth = opts.width ?? 390;
  win.innerHeight = opts.height ?? 844;
  win.sessionStorage = storage.api;
  win.getComputedStyle = (v: FakeVideo) => v.style;
  win.location = {
    get href() {
      return currentUrl;
    },
  };

  const FakeDate = {
    now() {
      return clock;
    },
  };

  const context = NodeVM.createContext({
    window: win,
    document: doc,
    location: win.location,
    URL,
    Date: FakeDate,
    Object,
    Array,
    Math,
    JSON,
    RegExp,
    parseInt,
    parseFloat,
    isFinite,
  });

  const run = (script: string) => NodeVM.runInContext(script, context);
  const readRaw = () => storage.map.get(VIDEO_RESUME_STORAGE_KEY) ?? null;
  const readParsed = () => {
    const raw = readRaw();
    return raw
      ? (JSON.parse(raw) as {
          v: number;
          items: Record<string, { t: number; d: number; at: number; a: number; c: number }>;
        })
      : null;
  };

  return {
    win,
    doc,
    storage,
    run,
    readRaw,
    readParsed,
    advance(ms: number) {
      clock += ms;
    },
    setUrl(url: string) {
      currentUrl = url;
    },
    setVideos(next: FakeVideo[]) {
      videos = next;
    },
    setAdShowing(next: boolean) {
      adShowing = next;
    },
    hide() {
      doc.hidden = true;
      doc.dispatch("visibilitychange");
    },
    show() {
      doc.hidden = false;
      doc.dispatch("visibilitychange");
    },
    reload() {
      const next = createHarness({
        url: currentUrl,
        videos,
        storage,
        adShowing,
        startTime: clock,
        width: opts.width,
        height: opts.height,
      });
      next.run(VIDEO_RESUME_SCRIPT);
      return next;
    },
  };
}

describe("videoResume 脚本基础与隐私边界", () => {
  it("注入脚本语法合法且不含自动 play、轮询、MutationObserver 或联网代码", () => {
    expect(() => new Function(VIDEO_RESUME_SCRIPT)).not.toThrow();
    expect(() => new Function(VIDEO_RESUME_CAPTURE_SCRIPT)).not.toThrow();
    expect(() => new Function(VIDEO_RESUME_WAKE_SCRIPT)).not.toThrow();
    expect(VIDEO_RESUME_SCRIPT).not.toMatch(
      /\.play\s*\(|MutationObserver|setInterval|\beval\s*\(|\bfetch\s*\(|XMLHttpRequest|postMessage/,
    );
  });

  it("重复注入去重，不叠加监听", () => {
    const h = createHarness({ url: "https://x.com/theo/status/1800000000000000001" });
    h.run(VIDEO_RESUME_SCRIPT);
    h.run(VIDEO_RESUME_SCRIPT);
    expect(h.doc.listenerCount("timeupdate")).toBe(1);
    expect(h.doc.listenerCount("visibilitychange")).toBe(1);
    expect(h.win.listenerCount("pagehide")).toBe(1);
  });

  it("URL 过滤只放行 X 与 YouTube 公开页面", () => {
    const allowed = [
      "https://x.com/theo/status/1800000000000000001/mediaViewer?currentTweet=1800000000000000002&currentTweetUser=theo",
      "https://x.com/i/immersive_timeline?currentTweet=1800000000000000002",
      "https://x.com/alice/status/1800000000000000003",
      "https://mobile.twitter.com/alice/status/1800000000000000003",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://m.youtube.com/shorts/dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
    ];
    const blocked = [
      "https://x.com/messages/123",
      "https://x.com/i/chat/123",
      "https://x.com/i/grok",
      "https://x.com/notifications",
      "https://x.com/settings/account",
      "https://x.com/compose/post",
      "https://x.com/login",
      "https://x.com/bookmarks",
      "https://x.com/lists",
      "https://www.youtube.com/account",
      "https://www.youtube.com/feed/history",
      "https://studio.youtube.com/video/abc123/edit",
      "https://example.com/private?token=abc",
      "about:blank",
      "javascript:alert(1)",
    ];
    for (const url of [...allowed, ...blocked]) {
      const v = makeVideo({ currentTime: 12, duration: 100 });
      const h = createHarness({ url, videos: [v] });
      h.run(VIDEO_RESUME_SCRIPT);
      h.doc.dispatch("timeupdate", v);
      expect(h.readRaw() !== null, url).toBe(allowed.includes(url));
    }
  });

  it("sessionStorage 只存归一化视频键与数值，不存用户名、参数、链接或字幕", () => {
    const v = makeVideo({ currentTime: 48.3, duration: 240 });
    const h = createHarness({
      url: "https://x.com/theo/status/1800000000000000001/mediaViewer?currentTweet=1800000000000000002&currentTweetUser=theo&token=topsecret",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v);

    const raw = h.readRaw() ?? "";
    expect(raw).toContain("x:1800000000000000002");
    expect(raw).not.toContain("1800000000000000001");
    expect(raw).not.toContain("theo");
    expect(raw).not.toContain("token");
    expect(raw).not.toContain("topsecret");
    expect(raw).not.toContain("mediaViewer");
    expect(raw).not.toContain("https://");
  });
});

describe("X mediaViewer / immersive_timeline / 普通帖子续播", () => {
  it("mediaViewer 锁屏后同页回零只恢复一次且不自动 play；再次锁屏可开启新周期", () => {
    const v = makeVideo({ currentTime: 42.5, duration: 180 });
    const h = createHarness({
      url: "https://x.com/theo/status/1800000000000000001/mediaViewer?currentTweet=1800000000000000002&currentTweetUser=theo",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v);
    h.hide();

    // 模拟锁屏解锁后播放器归零。
    v.currentTime = 0;
    h.show();
    expect(v.currentTime).toBe(42.5);
    expect(v.playCalls).toBe(0);

    // 同一解锁周期内再次归零或触发 loadedmetadata 不反复恢复。
    v.currentTime = 0;
    h.doc.dispatch("loadedmetadata", v);
    h.doc.dispatch("canplay", v);
    expect(v.currentTime).toBe(0);

    // 在 42.5s 处重新锁屏再解锁，作为新周期恢复。
    v.currentTime = 42.5;
    h.hide();
    v.currentTime = 0;
    h.show();
    expect(v.currentTime).toBe(42.5);
    expect(v.playCalls).toBe(0);
  });

  it("mediaViewer 解锁后销毁重建 video 节点且 hide 前已归零时仍能恢复", () => {
    const v1 = makeVideo({ currentTime: 65, duration: 300 });
    const h = createHarness({
      url: "https://x.com/theo/status/1800000000000000001/mediaViewer?currentTweet=1800000000000000002&currentTweetUser=theo",
      videos: [v1],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v1);

    // 模拟系统/X 在 visibilitychange 之前先将 currentTime 归零。
    v1.currentTime = 0;
    h.hide();
    expect(h.readParsed()?.items["x:1800000000000000002"]?.t).toBe(65);
    expect(h.readParsed()?.items["x:1800000000000000002"]?.a).toBe(1);

    // 解锁后替换新 <video>，先 readyState=0 不提前写入，loadedmetadata 时恢复。
    const v2 = makeVideo({ currentTime: 0, duration: Number.NaN, readyState: 0 });
    h.setVideos([v2]);
    h.show();
    expect(v2.currentTime).toBe(0);

    v2.duration = 300;
    v2.readyState = 1;
    h.doc.dispatch("loadedmetadata", v2);
    expect(v2.currentTime).toBe(65);
    expect(v2.playCalls).toBe(0);
  });

  it("immersive_timeline 支持 currentTweet 与 article/time，二者均缺时不误保存", () => {
    const v = makeVideo({ currentTime: 30, duration: 120 });
    const h = createHarness({ url: "https://x.com/i/immersive_timeline", videos: [v] });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v);
    expect(h.readRaw()).toBeNull();

    // 补上 currentTweet 后独立保存并恢复。
    h.setUrl("https://x.com/i/immersive_timeline?currentTweet=1800000000000000099");
    h.doc.dispatch("timeupdate", v);
    h.hide();
    v.currentTime = 0;
    h.show();
    expect(v.currentTime).toBe(30);

    // 无 currentTweet 时用 article + time。
    const article = makeArticle([makeLink("https://x.com/alice/status/1800000000000000088", true)]);
    const v2 = makeVideo({ currentTime: 18, duration: 90, article });
    h.setUrl("https://x.com/i/immersive_timeline");
    h.setVideos([v2]);
    h.advance(3000);
    h.doc.dispatch("timeupdate", v2);
    h.hide();
    v2.currentTime = 0;
    h.show();
    expect(v2.currentTime).toBe(18);
  });

  it("切换视频不串进度，同贴多视频与 /video/1 正确归一化", () => {
    // /status/<id>/video/1 与 /status/<id> 共享 x:<id>
    const vSingle = makeVideo({ currentTime: 25, duration: 100 });
    const h1 = createHarness({
      url: "https://x.com/alice/status/1800000000000000010/video/1",
      videos: [vSingle],
    });
    h1.run(VIDEO_RESUME_SCRIPT);
    h1.doc.dispatch("timeupdate", vSingle);
    h1.hide();
    h1.setUrl("https://x.com/alice/status/1800000000000000010");
    vSingle.currentTime = 0;
    h1.show();
    expect(vSingle.currentTime).toBe(25);

    // mediaViewer 中从 tweet A 切到 tweet B 时，不把 A 的进度恢复到 B。
    const vm = makeVideo({ currentTime: 55, duration: 200 });
    const h2 = createHarness({
      url: "https://x.com/theo/status/1800000000000000011/mediaViewer?currentTweet=1800000000000000011",
      videos: [vm],
    });
    h2.run(VIDEO_RESUME_SCRIPT);
    h2.doc.dispatch("timeupdate", vm);
    h2.hide();
    h2.setUrl(
      "https://x.com/theo/status/1800000000000000011/mediaViewer?currentTweet=1800000000000000012",
    );
    vm.currentTime = 0;
    h2.show();
    expect(vm.currentTime).toBe(0);

    // 同贴双视频按 v0 / v1 隔离，并列可见时不盲目武装。
    const article = makeArticle([makeLink("https://x.com/alice/status/1800000000000000013", true)]);
    const va = makeVideo({
      currentTime: 20,
      duration: 100,
      paused: true,
      article,
      rect: { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 },
    });
    const vb = makeVideo({
      currentTime: 0,
      duration: 100,
      paused: true,
      article,
      rect: { left: 200, top: 0, right: 400, bottom: 200, width: 200, height: 200 },
    });
    const h3 = createHarness({
      url: "https://x.com/alice/status/1800000000000000013",
      videos: [va, vb],
      width: 400,
      height: 800,
    });
    h3.run(VIDEO_RESUME_SCRIPT);
    h3.hide();
    expect(h3.readRaw()).toBeNull();

    // 只有 va 主导可见时，只保存并恢复 x:...:v0，vb 保持 0。
    vb.rect = { left: 500, top: 0, right: 700, bottom: 200, width: 200, height: 200 };
    h3.hide();
    expect(h3.readParsed()?.items["x:1800000000000000013:v0"]?.t).toBe(20);
    va.currentTime = 0;
    vb.currentTime = 0;
    h3.show();
    expect(va.currentTime).toBe(20);
    expect(vb.currentTime).toBe(0);
  });

  it("引用帖缺少可靠 time 链接时不误绑到主帖", () => {
    const quoteBox = makeQuoteBox([
      makeLink("https://x.com/bob/status/1800000000000000077", false),
    ]);
    const article = makeArticle([makeLink("https://x.com/alice/status/1800000000000000066", true)]);
    const v = makeVideo({ currentTime: 40, duration: 150, article, quoteBox });
    const h = createHarness({
      url: "https://x.com/alice/status/1800000000000000066",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v);
    expect(h.readRaw()).toBeNull();
  });
});

describe("YouTube 同标签刷新与广告/时长防护", () => {
  it("同标签页刷新（复用 sessionStorage）恢复一次，广告与时长不匹配拒绝恢复", () => {
    const v = makeVideo({ currentTime: 120, duration: 600, isMainYt: true });
    const h1 = createHarness({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
      videos: [v],
    });
    h1.run(VIDEO_RESUME_SCRIPT);
    h1.doc.dispatch("timeupdate", v);

    // 广告播放时不覆盖主视频进度，也不把 120s 套到 15s 广告上。
    h1.setAdShowing(true);
    v.currentTime = 3;
    v.duration = 15;
    h1.advance(3000);
    h1.doc.dispatch("timeupdate", v);
    h1.doc.dispatch("loadedmetadata", v);
    expect(h1.readParsed()?.items["yt:dQw4w9WgXcQ"]?.t).toBe(120);
    expect(v.currentTime).toBe(3);

    // 同标签页刷新，恢复到 120s，随后再次刷新不重复恢复（c=1）。
    const vReload = makeVideo({ currentTime: 0, duration: 600, isMainYt: true });
    const h2 = h1.reload();
    h2.setAdShowing(false);
    h2.setVideos([vReload]);
    h2.doc.dispatch("loadedmetadata", vReload);
    expect(vReload.currentTime).toBe(120);
    expect(vReload.playCalls).toBe(0);

    const vReloadAgain = makeVideo({ currentTime: 0, duration: 600, isMainYt: true });
    const h3 = h2.reload();
    h3.setVideos([vReloadAgain]);
    h3.doc.dispatch("loadedmetadata", vReloadAgain);
    expect(vReloadAgain.currentTime).toBe(0);

    // 时长差异过大时拒绝恢复。
    const mismatch = makeVideo({ currentTime: 120, duration: 300, isMainYt: true });
    const h4 = createHarness({ url: "https://youtu.be/abc123XYZ", videos: [mismatch] });
    h4.run(VIDEO_RESUME_SCRIPT);
    h4.doc.dispatch("timeupdate", mismatch);
    h4.hide();
    mismatch.currentTime = 0;
    mismatch.duration = 45;
    h4.show();
    expect(mismatch.currentTime).toBe(0);
  });
});

describe("不干预用户拖回开头、播放完、短片、RN 钩子与存储降级", () => {
  it("用户主动拖回开头（有手势）立即清除快照，后续锁屏不拉回", () => {
    const v = makeVideo({ currentTime: 50, duration: 200 });
    const h = createHarness({
      url: "https://x.com/alice/status/1800000000000000020",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v);
    h.hide();
    h.show();

    // 用户触摸并拖回 0s。
    h.doc.dispatch("touchstart");
    v.currentTime = 0;
    h.doc.dispatch("seeking", v);
    h.doc.dispatch("seeked", v);
    expect(h.readRaw()).toBeNull();
    expect(v.currentTime).toBe(0);

    h.hide();
    h.show();
    expect(v.currentTime).toBe(0);
  });

  it("播放器在首次跳转结束前换源导致 emptied 时仅补一次", () => {
    const v = makeVideo({ currentTime: 11.5, duration: 26 });
    const h = createHarness({
      url: "https://x.com/demo/status/123456789/mediaViewer?currentTweet=987654321",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.hide();
    v.currentTime = 0;
    h.show();
    expect(v.currentTime).toBe(11.5);
    for (const target of [11.5, 0]) {
      v.currentTime = 0;
      h.doc.dispatch("emptied", v);
      h.doc.dispatch("loadedmetadata", v);
      expect(v.currentTime).toBe(target);
    }
  });

  it("长时间播放后锁屏期间发生 seek 回零，解锁时恢复", () => {
    const v = makeVideo({ currentTime: 54, duration: 180 });
    const h = createHarness({
      url: "https://x.com/i/immersive_timeline?currentTweet=123456789",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.advance(100000);
    h.hide();
    h.advance(45000);
    v.currentTime = 0;
    h.doc.dispatch("seeking", v);
    h.doc.dispatch("seeked", v);
    expect(v.currentTime).toBe(0);
    h.show();
    expect(v.currentTime).toBe(54);
  });

  it("解锁恢复窗口内无手势的 seeked 回零可恢复一次，之后不重复干预", () => {
    const v = makeVideo({ currentTime: 50, duration: 200 });
    const h = createHarness({
      url: "https://x.com/alice/status/1800000000000000021",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v);
    h.hide();
    // 刚解锁时尚未归零。
    h.show();
    expect(v.currentTime).toBe(50);

    // 300ms 后播放器无手势主动重置到 0 并触发 seeking/seeked。
    h.advance(300);
    v.currentTime = 0;
    h.doc.dispatch("seeking", v);
    h.doc.dispatch("seeked", v);
    expect(v.currentTime).toBe(50);

    // 再次归零不再干预。
    v.currentTime = 0;
    h.doc.dispatch("seeking", v);
    h.doc.dispatch("seeked", v);
    expect(v.currentTime).toBe(0);
  });

  it("播放结束、短视频循环回绕、极短 GIF 与直播流均不恢复", () => {
    const v = makeVideo({ currentTime: 50, duration: 100 });
    const h = createHarness({
      url: "https://x.com/alice/status/1800000000000000022",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.doc.dispatch("timeupdate", v);
    v.ended = true;
    h.doc.dispatch("ended", v);
    expect(h.readRaw()).toBeNull();
    v.ended = false;
    v.currentTime = 0;
    h.hide();
    h.show();
    expect(v.currentTime).toBe(0);

    // 循环视频自然回绕清快照。
    v.currentTime = 99;
    h.advance(3000);
    h.doc.dispatch("timeupdate", v);
    v.currentTime = 0.2;
    h.doc.dispatch("timeupdate", v);
    expect(h.readRaw()).toBeNull();

    // 短于 5s 的片子与直播流（Infinity）不保存。
    const gif = makeVideo({ currentTime: 2.5, duration: 4 });
    h.setVideos([gif]);
    h.doc.dispatch("timeupdate", gif);
    expect(h.readRaw()).toBeNull();

    const live = makeVideo({ currentTime: 120, duration: Number.POSITIVE_INFINITY });
    h.setVideos([live]);
    h.doc.dispatch("timeupdate", live);
    expect(h.readRaw()).toBeNull();
  });

  it("RN CAPTURE 钩子后紧跟 pause（document.hidden 仍为 false）仍保留 armed 并在 WAKE 时恢复", () => {
    const v = makeVideo({ currentTime: 77, duration: 300 });
    const h = createHarness({
      url: "https://x.com/alice/status/1800000000000000023",
      videos: [v],
    });
    h.run(VIDEO_RESUME_SCRIPT);
    h.run(VIDEO_RESUME_CAPTURE_SCRIPT);
    // 模拟 XPanelScreen 的 PAUSE_MEDIA_SCRIPT 在 tab 切换时触发 pause。
    h.doc.dispatch("pause", v);
    expect(h.readParsed()?.items["x:1800000000000000023"]?.a).toBe(1);

    v.currentTime = 0;
    h.run(VIDEO_RESUME_WAKE_SCRIPT);
    expect(v.currentTime).toBe(77);
  });

  it("sessionStorage 抛异常时不崩溃，同页内存兜底仍可续播；坏数据/过期数据被丢弃", () => {
    const v = makeVideo({ currentTime: 33, duration: 120 });
    const broken = createHarness({
      url: "https://x.com/alice/status/1800000000000000024",
      videos: [v],
      storage: makeStorage({}, true),
    });
    broken.run(VIDEO_RESUME_SCRIPT);
    broken.doc.dispatch("timeupdate", v);
    broken.hide();
    v.currentTime = 0;
    broken.show();
    expect(v.currentTime).toBe(33);

    const now = 1_700_000_000_000;
    const seeded = makeStorage({
      [VIDEO_RESUME_STORAGE_KEY]: JSON.stringify({
        v: 1,
        items: {
          "x:1800000000000000025": { t: 40, d: 200, at: now - 3 * 60 * 60 * 1000, a: 1, c: 0 },
          "https://evil.example/token=1": { t: 40, d: 200, at: now, a: 1, c: 0 },
          "x:1800000000000000026": { t: 1.5, d: 200, at: now, a: 1, c: 0 },
        },
      }),
    });
    const v2 = makeVideo({ currentTime: 0, duration: 200 });
    const clean = createHarness({
      url: "https://x.com/alice/status/1800000000000000025",
      videos: [v2],
      storage: seeded,
      startTime: now,
    });
    clean.run(VIDEO_RESUME_SCRIPT);
    clean.doc.dispatch("loadedmetadata", v2);
    expect(v2.currentTime).toBe(0);
  });
});
