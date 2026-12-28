import { ReviewCommentContextRecord } from "@t3tools/contracts/composerContext";
import { formatQuoteForProvider, webQuoteDisplay } from "@t3tools/shared/composerQuote";
import * as Schema from "effect/Schema";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

import { buildQuoteContext, parsePageQuote } from "./browserQuote.cn";
import { parsePageMessage, quoteRequestScript } from "./pageScripts.cn";

const isQuoteRecord = Schema.is(ReviewCommentContextRecord);
const xPage = { url: "https://x.com/taehkimmm/status/2135918417429610755", title: "对话" };
const ad = `<article><div data-testid="User-Name">Grok @grok</div>
  <div data-testid="tweetText">推广广告</div></article>`;
const reply = `<article><a href="/other/status/456"><time>1h</time></a>
  <div data-testid="tweetText">无关回复</div></article>`;
const post = `<article><div data-testid="User-Name">Taeh @taehkimmm</div>
  <a href="/taehkimmm/status/2135918417429610755"><time>2h</time></a>
  <div data-testid="tweetText">主帖正文</div><button>显示原文</button>
  <div data-testid="quoteTweet"><a href="/author/status/123"><time>1d</time></a>
  <div data-testid="tweetText">引用正文</div></div></article>`;

function captureQuote(html: string, { url = xPage.url, selection = "", fail = false } = {}) {
  const doc = document.implementation.createHTMLDocument("对话");
  doc.body.innerHTML = `<main><h1>对话</h1>${html}</main>`;
  for (const element of [doc.body, ...doc.querySelectorAll("main,article")]) {
    Object.defineProperty(element, "innerText", { value: element.textContent });
  }
  if (fail) {
    doc.querySelectorAll = () => {
      throw new Error("提取失败");
    };
  }
  let replyMessage = "";
  NodeVM.runInNewContext(quoteRequestScript("quote-1"), {
    document: doc,
    location: { href: url },
    URL,
    innerHeight: 800,
    window: {
      getSelection: () => selection,
      ReactNativeWebView: { postMessage: (message: string) => (replyMessage = message) },
    },
  });
  return parsePageMessage(replyMessage);
}

describe("手机浏览器 X 引文", () => {
  it("注入脚本与共享提取器同步", () => {
    const generator = new NodeURL.URL(
      "../../../../../packages/shared/scripts/generate-x-post-quote.cn.mjs",
      import.meta.url,
    );
    NodeChildProcess.execFileSync(process.execPath, [NodeURL.fileURLToPath(generator), "--check"]);
  });

  it("按当前帖子 ID 找主帖，保留单独的引用和机翻标签", () => {
    const quote = parsePageQuote(captureQuote(ad + reply + post), xPage, xPage.url);
    expect(quote).toMatchObject({ kind: "x-post", url: xPage.url });
    expect(quote.text).toBe(
      `主帖链接：${xPage.url}\n作者：Taeh @taehkimmm\n时间：2026-12-24T02:00:08.817Z\n\n主帖正文\n\n` +
        "引用的帖子：@author\n链接：https://x.com/author/status/123\n引用正文\n\n" +
        "未取到上下文：页面上没有可确认的对话列表。",
    );
    expect(buildQuoteContext(quote, "x-1").rangeLabel).toBe("X 页面机翻");
  });

  it("时间线引文链接到命中的帖子", () => {
    const page = { url: "https://mobile.twitter.com/home", title: "首页" };
    const quote = parsePageQuote(captureQuote(ad + post, page), page, "https://mobile.twitter.com");
    expect(quote).toMatchObject({ kind: "x-post", url: xPage.url });
  });

  it("新版界面的上下文和各帖链接原样进入草稿", () => {
    const fixture = NodeFS.readFileSync(
      new NodeURL.URL(
        "../../../../web/src/browser/quote/fixtures/x-status-2026-11.cn.html",
        import.meta.url,
      ),
      "utf8",
    );
    const page = { url: "https://x.com/fixture_a/status/2100002000000000000", title: "对话" };
    const quote = parsePageQuote(captureQuote(fixture, page), page, page.url);
    expect(quote.kind).toBe("x-post");
    const { diff } = buildQuoteContext(quote, "x-1");
    expect(diff).toBe(quote.text);
    expect(diff.match(/(?<=链接：)\S+/g)).toEqual([
      page.url,
      "https://x.com/fixture_a/status/2100003000000000000",
      "https://x.com/fixture_b/status/2100004000000000000",
      "https://x.com/fixture_c/status/2100005000000000000",
      "https://x.com/fixture_e/status/2100006000000000000",
    ]);
  });

  it("缺少时间链接时按帖子自身链接认主帖，正文里提到的不算", () => {
    const untimed = post.replace("<time>2h</time>", "图片");
    const read = (html: string) => parsePageQuote(captureQuote(html), xPage, xPage.url);
    expect(read(ad + untimed).kind).toBe("x-post");
    const direct = { ...xPage, url: xPage.url.replace("/taehkimmm/", "/i/") };
    expect(parsePageQuote(captureQuote(untimed, direct), direct, direct.url).url).toBe(xPage.url);
    const bodyLink = untimed.replace(
      /(<a[^>]*>图片<\/a>)\s*<div data-testid="tweetText">/,
      '<div data-testid="tweetText">$1',
    );
    expect(read(bodyLink).kind).toBe("link");
    expect(read(untimed + untimed).text.match(/主帖正文/g)).toHaveLength(1);
  });

  it("核对当前页和平台提供的来源，仅接受 X 帖子地址", () => {
    const quote = { ...captureQuote(post), sourceLabel: "网页自行声明的来源", translated: false };
    const read = (raw: unknown, source = "https://x.com") => parsePageQuote(raw, xPage, source);
    expect(buildQuoteContext(read(quote), "x-1").rangeLabel).toBe("X");
    expect(read(quote, "https://example.com").kind).toBe("link");
    expect(read(quote, "https://example.com/path/@x.com").kind).toBe("link");
    expect(read({ ...quote, pageUrl: "https://x.com/home" }).kind).toBe("link");
    expect(read({ ...quote, postUrl: "https://x.com/other/status/456" }).kind).toBe("link");
    expect(read({ ...quote, postUrl: "https://x.com@other.example/post" }).kind).toBe("link");
    expect(read({ ...quote, kind: "page" }).kind).toBe("link");
  });

  it("拒绝错页、跨源和无正文回执时，链接标题只取自浏览器", () => {
    const raw = { ...captureQuote(post), title: "旧帖作者和正文摘要" };
    for (const quote of [
      parsePageQuote({ ...raw, pageUrl: "https://x.com/home" }, xPage, xPage.url),
      parsePageQuote(raw, xPage, "https://example.com"),
      parsePageQuote({ ...raw, kind: "link", text: "" }, xPage, xPage.url),
    ]) {
      expect(quote).toEqual({ kind: "link", ...xPage, text: xPage.url });
    }
  });

  it("主帖不在页面时把说明写进草稿，提取异常时只引用当前链接", () => {
    const missing = parsePageQuote(captureQuote(ad + reply), xPage, xPage.url);
    expect(missing).toMatchObject({ kind: "link", title: xPage.title, url: xPage.url });
    const record = buildQuoteContext(missing, "x-1");
    expect(record.diff).toBe(
      `主帖链接：${xPage.url}\n\n主帖已不在页面上，未取到内容，请回到主帖再引用`,
    );
    expect(record.rangeLabel).toBe("仅网页链接（未能读取正文）");
    const failed = parsePageQuote(captureQuote(post, { fail: true }), xPage, xPage.url);
    expect(failed).toEqual({ kind: "link", ...xPage, text: xPage.url });
    const forged = { ...captureQuote(ad + reply), postUrl: "https://x.com/other/status/456" };
    expect(parsePageQuote(forged, xPage, xPage.url).text).toBe(xPage.url);
  });

  it("优先引用选区，并保留非 X 页面采集", () => {
    const selection = parsePageQuote(captureQuote(ad + post, { selection: "手动选区" }), xPage);
    expect(selection).toMatchObject({ kind: "selection", text: "手动选区" });
    const ordinary = { url: "https://example.com/post", title: "Example" };
    const page = parsePageQuote(captureQuote("<article>通用正文</article>", ordinary), ordinary);
    expect(page).toMatchObject({ kind: "page", url: ordinary.url, text: "对话通用正文" });
  });

  it("读正文或选区时已经换页的，只留点击时的链接", () => {
    const clicked = { url: "https://example.com/a", title: "A" };
    const url = "https://example.com/b";
    const onlyLink = { kind: "link", ...clicked, text: clicked.url };
    expect(parsePageQuote(captureQuote("B 页正文", { url }), clicked)).toEqual(onlyLink);
    expect(parsePageQuote(captureQuote("", { url, selection: "B 页选区" }), clicked)).toEqual(
      onlyLink,
    );
    // 浏览器记录的地址可能没规范化，仍算同一页。
    const root = { url: "https://example.com", title: "首页" };
    const same = captureQuote("首页正文", { url: "https://example.com/" });
    expect(parsePageQuote(same, root)).toMatchObject({ kind: "page", url: root.url });
  });
});

describe("browserQuote 视频引文兼容", () => {
  it("视频引文复用 quote: 合同并保留自定义来源标签", () => {
    const record = buildQuoteContext(
      {
        kind: "video",
        title: "English Podcast Ep.1",
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95",
        sourceLabel: "视频进度 01:35 / 05:00 · 已加载字幕",
        text: "源链接：https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95\n[01:30] Fair point.",
      },
      "vid-q1",
    );
    expect(isQuoteRecord(record)).toBe(true);
    expect(record.sectionId).toBe("quote:vid-q1");
    expect(webQuoteDisplay(record)).toEqual({
      title: "English Podcast Ep.1",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95",
      source: "视频进度 01:35 / 05:00 · 已加载字幕",
    });
    expect(formatQuoteForProvider(record)).toContain("source: 视频进度 01:35 / 05:00 · 已加载字幕");
  });

  it("普通网页选区/正文/链接行为不变", () => {
    const page = { url: "https://example.com/a", title: "Example" };
    const selection = { kind: "selection", title: "T", text: "hi", pageUrl: page.url };
    expect(parsePageQuote(selection, page)).toEqual({
      kind: "selection",
      title: "T",
      url: "https://example.com/a",
      text: "hi",
    });
    expect(parsePageQuote({ kind: "page", text: "", pageUrl: page.url }, page).kind).toBe("link");
  });
});
