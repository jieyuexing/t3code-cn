// oxlint-disable effecttsgo/node-builtin-import -- 同步读两份脱敏页面夹具。
import * as NodeFS from "node:fs";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildPageQuoteScript,
  createExtractorRegistry,
  extractPageQuoteFromDocument,
} from "./extractors/registry.cn";
import { readPreviewPageQuote } from "./readPreviewPageQuote.cn";
import { PAGE_QUOTE_FALLBACK_SOURCE, PAGE_QUOTE_MAX_TEXT_CHARS } from "./types.cn";

type P5Node = DefaultTreeAdapterMap["node"];
type P5Element = DefaultTreeAdapterMap["element"];
type P5Parent = DefaultTreeAdapterMap["parentNode"];

interface TestRect {
  top: number;
  bottom: number;
  width: number;
  height: number;
}

class TestNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null = null;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
  }

  get parentElement(): TestElement | null {
    return this.parentNode instanceof TestElement ? this.parentNode : null;
  }

  get firstChild(): TestNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    const idx = siblings.indexOf(this);
    return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((child) => child.textContent).join("");
  }

  appendChild(child: TestNode): TestNode {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: TestNode): TestNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other: TestNode | null): boolean {
    let curr = other;
    while (curr) {
      if (curr === this) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  cloneNode(deep = false): TestNode {
    if (this.nodeType === 3) {
      const copy = new TestNode(3, "#text");
      copy.nodeValue = this.nodeValue;
      return copy;
    }
    if (this instanceof TestElement) {
      const copy = new TestElement(this.tagName);
      copy.attrs = new Map(this.attrs);
      copy.rect = this.rect ? { ...this.rect } : null;
      if (deep) {
        for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
      }
      return copy;
    }
    const copy = new TestNode(this.nodeType, this.nodeName);
    if (deep) {
      for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
    }
    return copy;
  }
}

class TestElement extends TestNode {
  tagName: string;
  attrs = new Map<string, string>();
  rect: TestRect | null = null;

  constructor(tagName: string) {
    super(1, tagName.toUpperCase());
    this.tagName = tagName.toUpperCase();
  }

  get children(): TestElement[] {
    return this.childNodes.filter((n): n is TestElement => n instanceof TestElement);
  }

  get href(): string {
    return this.getAttribute("href") ?? "";
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase());
  }

  getBoundingClientRect(): TestRect {
    return this.rect ?? { top: 0, bottom: 0, width: 0, height: 0 };
  }

  closest(selectorList: string): TestElement | null {
    const parts = splitSelectorList(selectorList);
    let curr: TestNode | null = this;
    while (curr) {
      if (curr instanceof TestElement) {
        const candidate = curr;
        if (parts.some((sel) => matchesCompound(candidate, sel))) {
          return candidate;
        }
      }
      curr = curr.parentNode;
    }
    return null;
  }

  querySelectorAll(selectorList: string): TestElement[] {
    const parts = splitSelectorList(selectorList);
    const out: TestElement[] = [];
    const visit = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (parts.some((sel) => matchesSelector(child, sel, this))) {
            out.push(child);
          }
          visit(child);
        }
      }
    };
    visit(this);
    return out;
  }

  querySelector(selectorList: string): TestElement | null {
    return this.querySelectorAll(selectorList)[0] ?? null;
  }
}

function splitSelectorList(selectorList: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inBracket = false;
  let quote: string | null = null;
  for (const ch of selectorList) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[") inBracket = true;
    else if (ch === "]") inBracket = false;
    if (ch === "," && !inBracket) {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function matchesSelector(el: TestElement, selector: string, scopeRoot: TestNode): boolean {
  const segments = selector.trim().split(/\s+/);
  const last = segments[segments.length - 1];
  if (!last || !matchesCompound(el, last)) return false;
  if (segments.length === 1) return true;
  let curr: TestNode | null = el.parentNode;
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    const seg = segments[i]!;
    while (curr && curr !== scopeRoot) {
      if (curr instanceof TestElement && matchesCompound(curr, seg)) break;
      curr = curr.parentNode;
    }
    if (!curr || curr === scopeRoot) {
      return (
        curr === scopeRoot && curr instanceof TestElement && i === 0 && matchesCompound(curr, seg)
      );
    }
    curr = curr.parentNode;
  }
  return true;
}

function matchesCompound(el: TestElement, compound: string): boolean {
  if (compound === "*") return true;
  let rest = compound;
  const tagMatch = /^[a-zA-Z0-9_-]+/.exec(rest);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith(".")) {
      const clsMatch = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!clsMatch) return false;
      const clsList = (el.getAttribute("class") ?? "").split(/\s+/);
      if (!clsList.includes(clsMatch[1]!)) return false;
      rest = rest.slice(clsMatch[0].length);
      continue;
    }
    if (rest.startsWith("#")) {
      const idMatch = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!idMatch) return false;
      if (el.getAttribute("id") !== idMatch[1]) return false;
      rest = rest.slice(idMatch[0].length);
      continue;
    }
    if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end < 0) return false;
      const expr = rest.slice(1, end);
      rest = rest.slice(end + 1);
      const attrMatch = /^([a-zA-Z0-9_-]+)(?:(\^=|\*=|=)"([^"]*)")?$/.exec(expr);
      if (!attrMatch) return false;
      const attrVal = el.getAttribute(attrMatch[1]!);
      if (!attrMatch[2]) {
        if (attrVal === null) return false;
      } else {
        if (attrVal === null) return false;
        const expected = attrMatch[3] ?? "";
        if (attrMatch[2] === "=" && attrVal !== expected) return false;
        if (attrMatch[2] === "^=" && !attrVal.startsWith(expected)) return false;
        if (attrMatch[2] === "*=" && !attrVal.includes(expected)) return false;
      }
      continue;
    }
    return false;
  }
  return true;
}

function createTestDocument(
  html: string,
  options?: { readonly selection?: string; readonly innerHeight?: number },
): Document {
  const parsed = parse(html);
  const root = new TestNode(9, "#document");

  const convert = (node: P5Node): TestNode | null => {
    if (node.nodeName === "#text") {
      const t = new TestNode(3, "#text");
      t.nodeValue = (node as DefaultTreeAdapterMap["textNode"]).value;
      return t;
    }
    if (node.nodeName === "#documentType" || node.nodeName === "#comment") return null;
    const p5El = node as P5Element;
    const el = new TestElement(p5El.tagName);
    for (const attr of p5El.attrs ?? []) {
      el.attrs.set(attr.name.toLowerCase(), attr.value);
    }
    const rectAttr = el.getAttribute("data-test-rect");
    if (rectAttr) {
      const [top, bottom, width, height] = rectAttr.split(",").map(Number);
      el.rect = {
        top: top ?? 0,
        bottom: bottom ?? 0,
        width: width ?? 0,
        height: height ?? 0,
      };
    }
    for (const child of (p5El as P5Parent).childNodes ?? []) {
      const converted = convert(child);
      if (converted) el.appendChild(converted);
    }
    return el;
  };

  for (const child of parsed.childNodes) {
    const converted = convert(child);
    if (converted) root.appendChild(converted);
  }

  const fakeWindow = {
    innerHeight: options?.innerHeight ?? 800,
    getSelection: () => ({ toString: () => options?.selection ?? "" }),
  };

  const docEl =
    root.childNodes.find(
      (n): n is TestElement => n instanceof TestElement && n.tagName === "HTML",
    ) ?? null;
  const body = docEl?.querySelector("body") ?? null;
  const titleEl = docEl?.querySelector("title") ?? null;

  const docProxy = {
    nodeType: 9,
    documentElement: docEl,
    body,
    defaultView: fakeWindow,
    get title() {
      return titleEl?.textContent ?? "";
    },
    querySelector: (selector: string) =>
      docEl
        ? matchesSelector(docEl, selector, root)
          ? docEl
          : docEl.querySelector(selector)
        : null,
    querySelectorAll: (selector: string) => (docEl ? docEl.querySelectorAll(selector) : []),
  };

  return docProxy as unknown as Document;
}

function runSerializedScript(doc: Document, href: string): unknown {
  const script = buildPageQuoteScript();
  const fn = new Function("document", "window", "location", `return ${script};`) as (
    d: Document,
    w: unknown,
    l: { href: string },
  ) => unknown;
  return fn(doc, doc.defaultView, { href });
}

describe("browser page quote extractors", () => {
  it("prioritizes non-empty selection over X post and article extractors", () => {
    const doc = createTestDocument(
      `<!doctype html><html><head><title>X Post</title></head><body>
        <article>
          <div data-testid="User-Name">Alice @alice</div>
          <a href="/alice/status/12345"><time>1h</time></a>
          <div data-testid="tweetText">Full tweet body should not override selection.</div>
        </article>
      </body></html>`,
      { selection: "  Selected snippet from page  " },
    );

    const direct = extractPageQuoteFromDocument(doc, "https://x.com/alice/status/12345");
    expect(direct).toMatchObject({
      kind: "selection",
      source: "网页选区",
      title: "X Post",
      url: "https://x.com/alice/status/12345",
      text: "Selected snippet from page",
    });

    const scripted = runSerializedScript(doc, "https://x.com/alice/status/12345");
    expect(scripted).toMatchObject({
      kind: "selection",
      source: "网页选区",
      text: "Selected snippet from page",
    });
  });

  it("extracts X detail post with media, translation, partial marker, and isolates quoted post from main post", () => {
    const doc = createTestDocument(
      `<!doctype html><html><head><title>Alice on X</title></head><body>
        <article>
          <div data-testid="User-Name">Alice @alice</div>
          <a href="/alice/status/999001"><time>2h</time></a>
          <button><span>显示原文</span></button>
          <a data-testid="tweet-text-show-more-link" href="/alice/status/999001">显示更多</a>
          <img src="https://pbs.twimg.com/media/abc123?format=jpg&name=small" />
          <img src="https://pbs.twimg.com/media/def456?format=png&name=small" />
          <video></video>
          <div role="link">
            <div data-testid="User-Name">Bob @bob</div>
            <a href="/bob/status/888002"><time>5h</time></a>
            <div data-testid="tweetText">Quoted post text must NOT replace empty main text</div>
          </div>
        </article>
      </body></html>`,
    );

    const quote = extractPageQuoteFromDocument(doc, "https://x.com/alice/status/999001/photo/1");
    expect(quote.kind).toBe("x-post");
    expect(quote.url).toBe("https://x.com/alice/status/999001");
    expect(quote.source).toBe("X 页面机翻");
    expect(quote.translated).toBe(true);
    expect(quote.partial).toBe(true);
    // 主帖无正文时不得拿引用帖正文顶替
    const [mainPart, quotedPart] = quote.text.split("引用的帖子：");
    expect(mainPart).not.toContain("Quoted post text");
    expect(mainPart).toContain("（正文可能不全）");
    expect(mainPart).toContain("https://pbs.twimg.com/media/abc123?format=jpg&name=large");
    expect(mainPart).toContain("https://pbs.twimg.com/media/def456?format=png&name=large");
    expect(mainPart).toContain("[含视频]");
    expect(quotedPart).toMatch(/^Bob @bob\n链接：https:\/\/x\.com\/bob\/status\/888002\n/);
    expect(quotedPart).toContain("Quoted post text must NOT replace empty main text");

    // 序列化脚本在 X 详情页给出一致结果
    const scripted = runSerializedScript(
      doc,
      "https://x.com/alice/status/999001/photo/1",
    ) as Record<string, unknown>;
    expect(scripted.source).toBe("X 页面机翻");
    expect(scripted.url).toBe("https://x.com/alice/status/999001");
  });

  it("handles X non-detail timeline: picks topmost visible article or degrades safely when none visible", () => {
    const timelineDoc = createTestDocument(
      `<!doctype html><html><head><title>Home / X</title></head><body>
        <article data-test-rect="-500,-100,600,300">
          <div data-testid="User-Name">Above @above</div>
          <a href="/above/status/1001"><time>3h</time></a>
          <div data-testid="tweetText">Scrolled past tweet</div>
        </article>
        <article data-test-rect="40,320,600,280">
          <div data-testid="User-Name">TopVisible @topvis</div>
          <a href="/topvis/status/1002"><time>1h</time></a>
          <div data-testid="tweetText">Visible topmost tweet</div>
        </article>
      </body></html>`,
    );

    const visibleQuote = extractPageQuoteFromDocument(timelineDoc, "https://x.com/home");
    expect(visibleQuote.kind).toBe("x-post");
    expect(visibleQuote.url).toBe("https://x.com/topvis/status/1002");
    expect(visibleQuote.text).toBe(
      "帖子链接：https://x.com/topvis/status/1002\n作者：TopVisible @topvis\n\nVisible topmost tweet",
    );

    const emptyTimelineDoc = createTestDocument(
      `<!doctype html><html><head><title>Explore / X</title></head><body><div>Loading...</div></body></html>`,
    );
    const degraded = extractPageQuoteFromDocument(emptyTimelineDoc, "https://x.com/explore");
    expect(degraded.kind).toBe("x-post");
    expect(degraded.fallback).toBe(true);
    expect(degraded.url).toBe("https://x.com/explore");
    expect(degraded.notice).toContain("未定位到单条帖子");
  });

  it("extracts generic article without mutating DOM, strips noise, preserves formatting, and truncates over 8000 chars", () => {
    const longParagraph = "a".repeat(8500);
    const doc = createTestDocument(
      `<!doctype html><html><head>
        <title>Doc Page</title>
        <meta property="og:title" content="Deep Architecture Guide" />
        <meta name="author" content="Jane Doe" />
      </head><body>
        <nav><a href="/home">Site Nav</a></nav>
        <main>
          <div class="cookie-banner">Accept all cookies</div>
          <script>window.__secret = "leak";</script>
          <div aria-hidden="true">Hidden screen reader noise</div>
          <article>
            <h1>Overview</h1>
            <p>Read the <a href="/docs/spec">specification</a> carefully.</p>
            <ul><li>First point</li><li>Second point</li></ul>
            <pre><code class="language-ts">const x = 1;\nconsole.log(x);</code></pre>
            <p>${longParagraph}</p>
          </article>
          <aside>Related links sidebar</aside>
        </main>
        <footer>Copyright 2026</footer>
      </body></html>`,
    );

    const quote = extractPageQuoteFromDocument(doc, "https://example.com/guide");
    expect(quote.kind).toBe("article");
    expect(quote.title).toBe("Deep Architecture Guide");
    expect(quote.source).toBe("网页正文 · Jane Doe");
    expect(quote.truncated).toBe(true);
    expect(quote.notice).toContain("正文已截断");
    expect(quote.text.length).toBeLessThanOrEqual(PAGE_QUOTE_MAX_TEXT_CHARS);
    expect(quote.text).toContain("# Overview");
    expect(quote.text).toContain("[specification](https://example.com/docs/spec)");
    expect(quote.text).toContain("- First point");
    expect(quote.text).toContain("```ts\nconst x = 1;\nconsole.log(x);\n```");
    expect(quote.text).toContain("[正文已截断]");
    expect(quote.text).not.toContain("Site Nav");
    expect(quote.text).not.toContain("Accept all cookies");
    expect(quote.text).not.toContain("__secret");
    expect(quote.text).not.toContain("Hidden screen reader noise");
    expect(quote.text).not.toContain("Related links sidebar");
    // 原页面 DOM 不得被修改
    expect(doc.querySelectorAll("nav")).toHaveLength(1);
    expect(doc.querySelectorAll("script")).toHaveLength(1);
  });

  it("extracts Markdown tables with empty cells, escaped pipes, and headerless data", () => {
    const doc = createTestDocument(`<!doctype html><html><body><article>
      <p>A guide with two tables that explain the options and their values.</p>
      <table>
        <caption>Option reference</caption>
        <thead><tr><th>Name</th><th>Type</th><th>Default</th></tr></thead>
        <tbody>
          <tr><td>format | mode</td><td></td><td><code>a|b</code></td></tr>
          <tr><td>flags</td><td colspan="2">any</td></tr>
        </tbody>
      </table>
      <table><tbody>
        <tr><th scope="row" rowspan="2">alpha</th><td>1</td></tr>
        <tr><td>2</td></tr>
      </tbody></table>
      </article></body></html>`);

    const quote = extractPageQuoteFromDocument(doc, "https://example.com/guide");
    expect(quote.text).toContain(
      "Option reference\n\n| Name | Type | Default |\n| --- | --- | --- |\n" +
        "| format \\| mode |  | `a\\|b` |\n| flags | any |  |",
    );
    expect(quote.text).toContain("|  |  |\n| --- | --- |\n| alpha | 1 |\n|  | 2 |");
  });

  it.each([
    [1, 1000],
    [2, 1000],
    [3, 800],
    [10, 340],
  ])("preserves content after a %i-row table with a span of %i", (count, span) => {
    const doc = createTestDocument(`<article>
        <p>Summary of options and the following steps.</p>
        <table><tr><td colspan="${span}">Banner</td></tr>
        ${"<tr><td>Value</td></tr>".repeat(count - 1)}</table>
        <p>Text after the table.</p></article>`);
    const quote = extractPageQuoteFromDocument(doc, "https://example.com/guide");
    expect(quote.truncated).toBe(false);
    expect(quote.text).toContain("Banner");
    expect(quote.text).toContain("Text after the table.");
  });

  it("keeps table text when expanding a wide span across rows would exceed the table budget", () => {
    const rows = Array.from({ length: 8 }, (_, index) => `<tr><td>Line ${index}</td></tr>`).join(
      "",
    );
    const doc = createTestDocument(`<!doctype html><html><body><article>
      <p>A table with one very wide row and eight narrow values.</p>
      <table><caption>Options</caption><tbody>
        <tr><td colspan="1000">Wide label</td></tr>${rows}
      </tbody></table>
      <p>Text after the table.</p>
      </article></body></html>`);

    const quote = extractPageQuoteFromDocument(doc, "https://example.com/guide");
    expect(quote.text).toContain("Options\n\nWide label\n\nLine 0");
    expect(quote.text).toContain("Line 7\n\nText after the table.");
    expect(quote.truncated).toBe(false);
  });

  it("extracts linked figures from the serialized article reader and skips decorative images", () => {
    const doc =
      createTestDocument(`<!doctype html><html><head><base href="../assets/"></head><body><article>
      <p>This guide explains the flow illustrated by the diagram below.</p>
      <figure>
        <a href="detail/(large).png"><img src="diagram).png" alt="Overview [A] * B"></a>
        <figcaption>Figure 1: circuit diagram</figcaption>
      </figure>
      <p><img src="diagram).png" alt="Repeated diagram"></p>
      <p><img src="data:image/png;base64,AAAA" data-src="//cdn.example.com/second.png" alt="Details"></p>
      <p><img src="https://user:pass@cdn.example.com/secret.png" alt="Credentials"></p>
      <p><img src="javascript:alert(1)" alt="Script"></p>
      <p><img src="beacon.gif" width="1" height="1" alt="Beacon"></p>
      <p><img src="brand.svg" class="logo" alt="Brand"></p>
      <p><img src="ornament.svg" role="presentation"></p>
      <p><img src="author.png" style="width:50px;height:50px;border-radius:50%"></p>
      </article></body></html>`);
    const url = "https://example.com/blog/post/";
    const quote = extractPageQuoteFromDocument(doc, url);
    const expected = String.raw`[![Overview \[A\] \* B](https://example.com/blog/assets/diagram%29.png)](https://example.com/blog/assets/detail/%28large%29.png)`;
    expect(quote.text).toContain(expected + "\n\nFigure 1: circuit diagram");
    expect(quote.text).toContain("![Details](https://cdn.example.com/second.png)");
    expect(quote.text.match(/!\[/g)).toHaveLength(2);
    expect(runSerializedScript(doc, url)).toMatchObject({ text: quote.text });
  });

  it("supports registering additional site extractors into the registry", () => {
    const extractors = createExtractorRegistry([
      {
        id: "github-issue",
        match: (url) => url.hostname === "github.com",
        extract: (doc, url) => ({
          kind: "article",
          title: doc.title || "GitHub",
          url: url.href,
          text: "Issue body from custom extractor",
          source: "GitHub Issue",
        }),
      },
    ]);

    const doc = createTestDocument(
      `<!doctype html><html><title>Issue #42</title><body></body></html>`,
    );
    const result = extractPageQuoteFromDocument(doc, "https://github.com/org/repo/issues/42", {
      extractors,
    });
    expect(result).toMatchObject({
      kind: "article",
      title: "Issue #42",
      source: "GitHub Issue",
      text: "Issue body from custom extractor",
    });
  });

  it("reads from desktop webview and gracefully degrades on non-desktop, timeout, or script error", async () => {
    const webviewOk = {
      executeJavaScript: vi.fn(async () => ({
        kind: "article",
        title: "Extracted Title",
        url: "https://example.com/post",
        text: "Clean extracted body",
        source: "网页正文",
      })),
    };
    const okDoc = {
      querySelector: vi.fn((selector: string) =>
        selector.includes("data-preview-tab") ? webviewOk : null,
      ),
    } as unknown as Document;

    const okQuote = await readPreviewPageQuote({
      url: "https://example.com/post",
      title: "Fallback Title",
      runtimeTabId: "rt-1",
      tabId: "tab-1",
      doc: okDoc,
    });
    expect(okQuote).toMatchObject({
      kind: "article",
      title: "Extracted Title",
      text: "Clean extracted body",
      fallback: false,
    });

    // 非桌面（无 webview）优雅降级
    const missingQuote = await readPreviewPageQuote({
      url: "https://example.com/server-tab",
      title: "Server Tab",
      runtimeTabId: "rt-2",
      tabId: "tab-2",
      doc: null,
    });
    expect(missingQuote).toMatchObject({
      kind: "fallback",
      title: "Server Tab",
      url: "https://example.com/server-tab",
      text: "https://example.com/server-tab",
      source: PAGE_QUOTE_FALLBACK_SOURCE,
      fallback: true,
    });

    // 超时优雅降级
    const hangingWebview = {
      executeJavaScript: vi.fn(() => new Promise(() => {})),
    };
    const timeoutDoc = {
      querySelector: () => hangingWebview,
    } as unknown as Document;
    const timeoutQuote = await readPreviewPageQuote({
      url: "https://example.com/slow",
      title: "Slow Page",
      runtimeTabId: "rt-3",
      timeoutMs: 15,
      doc: timeoutDoc,
    });
    expect(timeoutQuote).toMatchObject({
      kind: "fallback",
      source: PAGE_QUOTE_FALLBACK_SOURCE,
      fallback: true,
    });

    // 脚本抛错优雅降级
    const errorWebview = {
      executeJavaScript: vi.fn(async () => {
        throw new Error("guest crashed");
      }),
    };
    const errorDoc = {
      querySelector: () => errorWebview,
    } as unknown as Document;
    const errorQuote = await readPreviewPageQuote({
      url: "https://example.com/err",
      title: "Err Page",
      runtimeTabId: "rt-4",
      doc: errorDoc,
    });
    expect(errorQuote).toMatchObject({
      kind: "fallback",
      source: PAGE_QUOTE_FALLBACK_SOURCE,
      fallback: true,
    });
  });
});

const X_MAIN_URL = "https://x.com/s_main/status/20";
const X_MISSING = "主帖已不在页面上，未取到内容，请回到主帖再引用";
const X_NO_LIST = "未取到上下文：页面上没有可确认的对话列表。";
const X_DAY = "2026-01-02T03:04:05.000Z";
const X_SECTIONS = {
  ancestors: "上级帖（按页面顺序）：",
  thread: "作者续帖（按页面顺序）：",
  replies: "已加载评论（按页面顺序）：",
};

function xText(text: string): string {
  return `<div data-testid="tweetText">${text}</div>`;
}

function xPost(
  id: number,
  text: string,
  options: { author?: string; name?: string; href?: string; extra?: string; attrs?: string } = {},
): string {
  const author = options.author ?? "s_user";
  const name = options.name ?? "Name";
  return `<article data-testid="tweet" ${options.attrs ?? ""}>
    <div data-testid="User-Name"><a href="/${author}"><span>${name}</span></a>
    <a href="/${author}"><span>@${author}</span></a> ·
    <a href="${options.href ?? `/${author}/status/${id}`}"><time datetime="${X_DAY}">1h</time></a></div>
    ${text ? xText(text) : ""}${options.extra ?? ""}</article>`;
}

const xMain = (text = "MAIN", extra = "") => xPost(20, text, { author: "s_main", extra });

function xCell(content: string, y?: number, attrs = ""): string {
  const style = y === undefined ? "" : `style="transform: translateY(${y}px); position: absolute;"`;
  return `<div data-testid="cellInnerDiv" ${style} ${attrs}>${content}</div>`;
}

function xList(cells: string[], attrs = ""): string {
  return `<section role="region" ${attrs}><h1 role="heading">Conversation</h1>
    <div aria-label="Timeline: Conversation"><div>${cells.join("")}</div></div></section>`;
}

function xQuoted(text: string): string {
  return `<div data-testid="quoteTweet"><div data-testid="User-Name">Ref @s_ref</div>
    <a href="/s_ref/status/15"><time datetime="${X_DAY}">2h</time></a>${text ? xText(text) : ""}</div>`;
}

function readX(html: string, href = X_MAIN_URL) {
  const doc = createTestDocument(
    `<!doctype html><html><head><title>合成对话</title></head><body>${html}</body></html>`,
  );
  const quote = extractPageQuoteFromDocument(doc, href);
  expect(runSerializedScript(doc, href)).toMatchObject({ text: quote.text, url: quote.url });
  expect(quote.text.length).toBeLessThanOrEqual(PAGE_QUOTE_MAX_TEXT_CHARS);
  expect(quote.text).toBe(Buffer.from(quote.text, "utf8").toString("utf8"));
  expect(quote.text.split("\n")[0]).toContain(quote.url);
  return quote;
}

/** 按分段拆开，断言帖子落在哪一段，而不只是出现过。 */
function xSections(text: string) {
  const found = Object.entries(X_SECTIONS)
    .map(([key, heading]) => ({ key, heading, at: text.indexOf(heading) }))
    .filter((section) => section.at >= 0)
    .sort((a, b) => a.at - b.at);
  const out: Record<string, string[]> = { ancestors: [], thread: [], replies: [] };
  found.forEach((section, index) => {
    const body = text.slice(section.at + section.heading.length, found[index + 1]?.at);
    out[section.key] = body
      .split(/\n\n\[\d+\] /)
      .slice(1)
      .map((entry) => entry.trim());
  });
  return {
    main: text.slice(0, found[0]?.at ?? text.length),
    order: found.map((section) => section.key),
    ...out,
  } as { main: string; order: string[]; ancestors: string[]; thread: string[]; replies: string[] };
}

const xEntry = (id: number, text: string, author = "s_user") =>
  `Name @${author} · ${X_DAY}\n链接：https://x.com/${author}/status/${id}\n${text}`;

function xFixture(name: string): string {
  // X 的页面标签之间没有空白，换行和缩进是格式化夹具时加的。
  return NodeFS.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").replace(
    /\s*\n\s*(?=<)|(?<=>)\s*\n\s*/g,
    "",
  );
}

const snowflakeIso = (id: string) =>
  new Date(Number(BigInt(id) >> 22n) + 1288834974657).toISOString();

describe("X 帖子引文", () => {
  it("新版界面夹具：主帖、引用帖与隐藏列表里的三条评论各归各段", () => {
    const quote = readX(
      xFixture("x-status-2026-11.cn.html"),
      "https://x.com/fixture_a/status/2100002000000000000",
    );
    const sections = xSections(quote.text);
    expect(sections.main).toBe(
      [
        "主帖链接：https://x.com/fixture_a/status/2100002000000000000",
        "作者：合成文字1 @fixture_a",
        `时间：${snowflakeIso("2100002000000000000")}`,
        "",
        "合成文字2",
        "https://pbs.twimg.com/media/Fixture01?format=jpg&name=large",
        "",
        `引用的帖子：合成文字5 @fixture_a · ${snowflakeIso("2100003000000000000")}`,
        "链接：https://x.com/fixture_a/status/2100003000000000000",
        "合成文字6",
        "",
        "以下仅含页面当前已加载的内容。",
        "",
        "",
      ].join("\n"),
    );
    expect(sections.order).toEqual(["replies"]);
    const reply = (id: string, who: string, text: string) =>
      `${who} · ${snowflakeIso(id)}\n链接：https://x.com/${who.split("@")[1]}/status/${id}\n${text}`;
    expect(sections.replies).toEqual([
      reply("2100004000000000000", "合成文字15 @fixture_b", "合成文字16"),
      reply("2100005000000000000", "合成文字17 @fixture_c", "合成文字18 @fixture_d 合成文字19"),
      reply("2100006000000000000", "合成文字20 @fixture_e", "合成文字21"),
    ]);
    expect(quote).toMatchObject({ partial: false, translated: false, fallback: false });
    expect(quote.text).not.toContain("__fixture");
  });

  it("旧版长文夹具：标题、头图与分段正文，不混入互动栏", () => {
    const quote = readX(
      xFixture("x-article-2026-02.cn.html"),
      "https://x.com/fixture_a/status/2100001000000000000",
    );
    expect(quote.text).toBe(
      [
        "主帖链接：https://x.com/fixture_a/status/2100001000000000000",
        "作者：合成文字1 @fixture_a",
        "时间：2026-05-01T00:00:00.000Z",
        "",
        "合成文字2",
        "",
        "合成文字3",
        "合成文字4",
        "合成文字5",
        "const a = 1;",
        "const b = 2;",
        "合成文字6",
        "合成文字7 NOTES.md 合成文字8",
        "https://pbs.twimg.com/media/Fixture03?format=jpg&name=large",
      ].join("\n"),
    );
    expect(quote.partial).toBe(false);
  });

  it("串中回复按单元格位置分段，引用帖归主帖，链接和正文逐段对应", () => {
    const quote = readX(
      xList([
        xCell(xPost(30, "REPLY-1"), 400),
        xCell(xPost(10, "ROOT"), 0),
        xCell(xPost(22, "SELF-LATER", { author: "s_main" }), 500),
        xCell(xMain("MAIN", xQuoted("QUOTED")), 200),
        xCell(xPost(11, "PARENT"), 100),
        xCell('<div role="separator"></div>', 250),
        xCell(xPost(21, "SELF", { author: "s_main" }), 300),
        xCell(xPost(30, "REPLY-1"), 600),
      ]),
    );
    const sections = xSections(quote.text);
    expect(sections.order).toEqual(["ancestors", "thread", "replies"]);
    expect(sections.main).toBe(
      `主帖链接：${X_MAIN_URL}\n作者：Name @s_main\n时间：${X_DAY}\n\nMAIN\n\n` +
        `引用的帖子：Ref @s_ref · ${X_DAY}\n链接：https://x.com/s_ref/status/15\nQUOTED\n\n` +
        "以下仅含页面当前已加载的内容。\n\n",
    );
    expect(sections.ancestors).toEqual([xEntry(10, "ROOT"), xEntry(11, "PARENT")]);
    expect(sections.thread).toEqual([xEntry(21, "SELF", "s_main")]);
    expect(sections.replies).toEqual([xEntry(30, "REPLY-1"), xEntry(22, "SELF-LATER", "s_main")]);
  });

  it("没有任何位置信息时按 DOM 顺序；引用帖没有链接时写明", () => {
    const quoted = `<div role="link" tabindex="0"><div data-testid="User-Name"><div>Ref</div><div>@s_ref</div>
      <time datetime="${X_DAY}">2h</time></div>${xText("QUOTED")}</div>`;
    const quote = readX(
      xList([xCell(xPost(10, "ROOT")), xCell(xMain("MAIN", quoted)), xCell(xPost(30, "REPLY"))]),
    );
    const sections = xSections(quote.text);
    expect(sections.main).toContain(`引用的帖子：Ref @s_ref · ${X_DAY}\n链接：未取到链接\nQUOTED`);
    expect(sections.main.match(/QUOTED/g)).toHaveLength(1);
    expect(sections.ancestors).toEqual([xEntry(10, "ROOT")]);
    expect(sections.replies).toEqual([xEntry(30, "REPLY")]);
  });

  it.each([
    [
      "昵称带 @",
      `<a href="/s_main">Jane @Org</a><a href="/s_main">@s_main</a>`,
      "Jane @Org @s_main",
    ],
    ["只有昵称", `<span>Jane @Org</span>`, "Jane @Org @s_main"],
    [
      "昵称账号同一链接",
      `<a href="/s_main"><span>Jane</span><span>@s_main</span></a>`,
      "Jane @s_main",
    ],
    ["时间混在姓名栏", `<span>Jane</span> · `, "Jane @s_main"],
  ])("%s：链接账号只取自地址和帖子链接", (_name, user, who) => {
    const quote = readX(
      `<article><div data-testid="User-Name">${user}
        <a href="/i/status/20"><time datetime="${X_DAY}">1h</time></a></div>${xText("MAIN")}</article>`,
    );
    expect(quote.url).toBe(X_MAIN_URL);
    expect(quote.text).toBe(
      `主帖链接：${X_MAIN_URL}\n作者：${who}\n时间：${X_DAY}\n\nMAIN\n\n${X_NO_LIST}`,
    );
  });

  it("其他帖子的 /i/status/ 链接原样保留，不拿昵称补账号", () => {
    const quote = readX(
      xList([
        xCell(xMain()),
        xCell(xPost(30, "REPLY", { name: "Jane @Org", href: "/i/status/30" })),
      ]),
    );
    expect(xSections(quote.text).replies[0]).toMatch(
      /\n链接：https:\/\/x\.com\/i\/status\/30\nREPLY$/,
    );
  });

  it.each([
    ["只剩评论", xList([xCell(xPost(30, "CURRENT"), 0)])],
    ["只在正文里提到", xList([xCell(xPost(30, '<a href="/s_main/status/20">x</a>'), 0)])],
    [
      "只作为引用帖出现",
      xList([
        xCell(
          xPost(30, "OUTER", {
            extra: xQuoted("INNER").replace("s_ref/status/15", "s_main/status/20"),
          }),
          0,
        ),
      ]),
    ],
    [
      "只在隐藏的旧对话里",
      xList([xCell(xMain("OLD")), xCell(xPost(40, "STALE"))], "hidden") +
        xList([xCell(xPost(30, "CURRENT"))]),
    ],
    [
      "推荐时间线",
      `<section aria-label="Timeline: Conversations you might enjoy">${xPost(40, "STALE")}</section>`,
    ],
    [
      "上一页还没换掉",
      `<link rel="canonical" href="https://x.com/s_user/status/40">${xList([xCell(xPost(40, "STALE"))])}`,
    ],
  ])("主帖不在页面（%s）时只给链接和说明", (_name, html) => {
    const quote = readX(html);
    expect(quote).toMatchObject({
      url: X_MAIN_URL,
      fallback: true,
      partial: true,
      notice: X_MISSING,
    });
    expect(quote.text).toBe(`主帖链接：${X_MAIN_URL}\n\n${X_MISSING}`);
  });

  it("不收列表外、隐藏的帖子，同 ID 取可见的一份", () => {
    const hiddenOld = xList(
      [xCell(xMain("OLD-MAIN")), xCell(xPost(40, "STALE"))],
      'hidden aria-hidden="true"',
    );
    const quote = readX(
      `<button aria-label="离开对话">…</button>${hiddenOld}${xPost(41, "OUTSIDE")}` +
        xList([
          xCell(xMain()),
          xCell(`<div aria-hidden="true">${xPost(30, "HIDDEN-COPY")}</div>`),
          xCell(`<div style="display: none">${xPost(50, "HIDDEN-REC")}</div>`),
          xCell(xPost(30, "CURRENT")),
        ]),
    );
    const sections = xSections(quote.text);
    expect(sections.main).toContain("\n\nMAIN\n\n");
    expect(sections.order).toEqual(["replies"]);
    expect(sections.replies).toEqual([xEntry(30, "CURRENT")]);
  });

  it("新版隐藏列表遇推荐标题停止；页面另有可见列表时不用它补上下文", () => {
    const item = (content: string) => `<li><div>${content}</div></li>`;
    const hidden = `<div hidden><ul>${item(xMain())}${item(xPost(40, "STALE"))}</ul></div>`;
    expect(xSections(readX(xMain() + hidden).text).replies).toEqual([xEntry(40, "STALE")]);
    const recommended = hidden.replace(
      "</ul>",
      `<li><h2>发现更多</h2></li>${item(xPost(50, "RECOMMENDED"))}</ul>`,
    );
    expect(xSections(readX(xMain() + recommended).text).replies).toEqual([xEntry(40, "STALE")]);
    const quote = readX(xMain() + hidden + `<ul>${item(xPost(30, "OTHER"))}</ul>`);
    expect(quote.text.endsWith(`MAIN\n\n${X_NO_LIST}`)).toBe(true);
  });

  it("主帖仍是信息流里的一条时不附相邻帖", () => {
    const old = readX(
      xList([
        xCell(xPost(40, "STALE", { attrs: 'tabindex="0"' }), 0),
        xCell(xPost(20, "MAIN", { author: "s_main", attrs: 'tabindex="0"' }), 100),
      ]),
    );
    expect(old.text.endsWith(`MAIN\n\n${X_NO_LIST}`)).toBe(true);
    const item = (id: number, post: string) =>
      `<li><div role="link" data-href="/x/status/${id}">${post}</div></li>`;
    const next = readX(`<ul>${item(40, xPost(40, "STALE"))}${item(20, xMain())}</ul>`);
    expect(next.text.endsWith(`MAIN\n\n${X_NO_LIST}`)).toBe(true);
  });

  it("部分单元格没有位置时略去它们，主帖没有位置时不分段", () => {
    const partly = xSections(
      readX(
        xList([
          xCell(xPost(32, "NO-POSITION")),
          xCell(xPost(30, "REPLY"), 300),
          xCell(xMain(), 100),
        ]),
      ).text,
    );
    expect(partly.order).toEqual(["replies"]);
    expect(partly.replies).toEqual([xEntry(30, "REPLY")]);
    const rects = xSections(
      readX(
        xList([
          xCell(xPost(30, "REPLY"), undefined, 'data-test-rect="300,380,380,80"'),
          xCell(xPost(32, "NO-RECT")),
          xCell(xMain(), undefined, 'data-test-rect="-650,-570,380,80"'),
          xCell(xPost(10, "ROOT"), undefined, 'data-test-rect="-900,-820,380,80"'),
        ]),
      ).text,
    );
    expect(rects.ancestors).toEqual([xEntry(10, "ROOT")]);
    expect(rects.replies).toEqual([xEntry(30, "REPLY")]);
    const lost = readX(xList([xCell(xMain()), xCell(xPost(30, "REPLY"), 300)]));
    expect(lost.text.endsWith(`MAIN\n\n${X_NO_LIST}`)).toBe(true);
  });

  it("按位置在推荐标题处停止，排序按钮、隐藏标题和分隔线不停", () => {
    const read = (between: string) =>
      xSections(
        readX(
          xList([
            xCell(xPost(51, "REC"), 500),
            xCell('<h2 role="heading"><span>Discover more</span></h2>', 400),
            xCell(xMain(), 100),
            xCell(between, 200),
            xCell(xPost(30, "CURRENT"), 300),
          ]),
        ).text,
      ).replies;
    for (const between of [
      '<h2><button role="button">おすすめ</button></h2>',
      '<h2><span role="button">发现更多</span></h2>',
      "<button><span>发现更多</span></button>",
      "<h2 hidden>发现更多</h2>",
      '<div aria-hidden="true"><h2>发现更多</h2></div>',
      '<div role="separator"></div>',
    ]) {
      expect(read(between)).toEqual([xEntry(30, "CURRENT")]);
    }
    expect(read("<h2>おすすめ</h2>")).toEqual([]);
  });

  it("广告只认头部独立标签，视频、卡片、长文、引用和昵称里的不算", () => {
    const quote = readX(
      xList([
        xCell(xMain()),
        xCell(
          `<article><div><span>Ad</span></div><a href="/s_ad/status/60"><time>1h</time></a>${xText("PROMOTED")}</article>`,
        ),
        xCell(
          xPost(31, "VIDEO", { extra: '<div data-testid="videoPlayer"><span>Ad</span></div>' }),
        ),
        xCell(
          xPost(32, "CARD", { extra: '<div data-testid="card.wrapper"><span>Ad</span></div>' }),
        ),
        xCell(
          xPost(33, "", {
            extra: '<div data-testid="twitterArticlePreview"><div>广告</div></div>',
          }),
        ),
        xCell(
          xPost(34, "", {
            name: "Ad",
            extra: '<div data-testid="videoPlayer"><span>Ad</span></div>',
          }),
        ),
        xCell(xPost(35, "", { extra: '<div data-testid="quoteTweet"><span>Ad</span></div>' })),
      ]),
    );
    expect(quote.text).not.toContain("PROMOTED");
    expect(xSections(quote.text).replies.map((entry) => /status\/(\d+)/.exec(entry)?.[1])).toEqual([
      "31",
      "32",
      "33",
      "34",
      "35",
    ]);
  });

  it("正文还原外链，保留表情、提及和换行", () => {
    const quote = readX(
      xPost(
        20,
        [
          '看<img alt="😀" src="https://abs.twimg.com/emoji/1.svg"> <a href="/s_user">@s_user</a>',
          '<a href="https://t.co/cut"><span aria-hidden="true">https://</span>example.com/very-long<span aria-hidden="true">…</span></a>',
          '<a href="https://t.co/full">example.com/full</a>',
          '<a href="https://t.co/label">自定义文字</a>',
          '<a href="https://example.com/real/path">example.com/re…</a>',
          '<a href="/hashtag/tag">#tag</a>',
        ].join("\n"),
        { author: "s_main" },
      ),
    );
    expect(quote.text).toContain(
      "\n\n看😀 @s_user\nhttps://example.com/very-long… (https://t.co/cut)\nexample.com/full\n" +
        "自定义文字 (https://t.co/label)\nhttps://example.com/real/path\n#tag\n\n",
    );
  });

  it("机翻和折叠只看控件，不看正文文字", () => {
    const flags = (text: string, extra = "") => {
      const { translated, partial, notice } = readX(xMain(text, extra));
      return { translated, partial, notice };
    };
    const none = { translated: false, partial: false, notice: undefined };
    expect(flags("<span>显示原文</span>")).toEqual(none);
    expect(flags('<a href="/hashtag/x">Show more</a>')).toEqual(none);
    expect(
      flags(
        "",
        '<div data-testid="twitterArticleRichTextView"><p><span>请点击显示原文按钮</span></p></div>',
      ),
    ).toEqual(none);
    expect(flags("MAIN", "<button><span>显示原文</span></button>")).toEqual({
      translated: true,
      partial: false,
      notice: "页面显示为机翻",
    });
    const folded = readX(xMain('正文…<button role="button">显示更多</button>'));
    expect(folded).toMatchObject({ partial: true, notice: "正文可能不全" });
    expect(folded.text).toContain("\n\n正文…\n（正文可能不全）");
  });

  it("长文预览取标题和摘要并标不全；主帖没有正文时写明", () => {
    const preview = readX(
      xMain(
        "",
        '<div data-testid="twitterArticlePreview"><div data-testid="twitterArticleTitle">TITLE</div><div>SUMMARY</div></div>',
      ),
    );
    expect(preview.partial).toBe(true);
    expect(preview.text).toContain("\n\nTITLE\nSUMMARY\n（正文可能不全）");

    const empty = readX(xList([xCell(xMain("")), xCell(xPost(30, "CURRENT"))]));
    expect(empty).toMatchObject({ partial: true, fallback: false, notice: "主帖正文未取到" });
    expect(xSections(empty.text).main).toContain("（主帖正文未取到）");
    expect(xSections(empty.text).replies).toEqual([xEntry(30, "CURRENT")]);
    expect(readX(xMain(""))).toMatchObject({ partial: true, fallback: true });

    const quotedOnly = readX(xMain("", xQuoted("ONLY-QUOTE")));
    expect(quotedOnly.partial).toBe(false);
    expect(quotedOnly.text.split("引用的帖子：")[0]).not.toContain("ONLY-QUOTE");
  });

  it("接近上限时先压引用帖，主帖正文最后动，截断提示传到桌面", () => {
    const count = (text: string, letter: string) => text.split(letter.repeat(5)).length - 1;
    const long = "Q".repeat(9000);
    const post = xMain("M".repeat(7880), xQuoted(long)).replaceAll(`datetime="${X_DAY}"`, "");
    for (const html of [post, xList([xCell(post)])]) {
      const edge = readX(html);
      expect(edge.text).toContain(`\n\n${"M".repeat(7880)}\n\n`);
      expect(edge.text).toContain("链接：https://x.com/s_ref/status/15\n");
      expect(edge.truncated).toBe(false);
    }
    const short = readX(xList([xCell(xMain("MAIN", xQuoted(long)))]));
    expect(count(short.text, "Q")).toBeGreaterThan(1500);
    expect(short.text).toHaveLength(PAGE_QUOTE_MAX_TEXT_CHARS);
    expect(short.truncated).toBe(false);

    const emoji = readX(xList([xCell(xMain("😀".repeat(4700)))]));
    expect(emoji).toMatchObject({ truncated: true, notice: "正文已截断" });
    expect(emoji.text).toContain("（主帖正文已截断）");
  });

  it("各段按条数和总字数裁剪，先裁评论，并写明省略条数", () => {
    const many = (from: number, count: number, text: string, author = "s_user") =>
      Array.from({ length: count }, (_, index) =>
        xCell(xPost(from + index, `${text}${index + 1}`, { author })),
      );
    const thread = (text: string) =>
      xList([
        ...many(100, 10, `A${text}`),
        xCell(xMain()),
        ...many(200, 12, `S${text}`, "s_main"),
        ...many(300, 15, `R${text}`),
      ]);
    const capped = readX(thread(""));
    const sections = xSections(capped.text);
    const ids = (entries: string[]) =>
      entries.map((entry) => Number(/status\/(\d+)/.exec(entry)?.[1]));
    expect(ids(sections.ancestors)).toEqual([100, 103, 104, 105, 106, 107, 108, 109]);
    expect(ids(sections.thread)).toEqual(Array.from({ length: 10 }, (_, index) => 200 + index));
    expect(ids(sections.replies)).toEqual(Array.from({ length: 12 }, (_, index) => 300 + index));
    expect(sections.ancestors.at(-1)).toContain("（已省略 2 条上级帖）");
    expect(sections.thread.at(-1)).toContain("（已省略 2 条作者续帖）");
    expect(sections.replies.at(-1)).toContain("（已省略 3 条已加载评论）");

    const clipped = readX(thread("x".repeat(500)));
    const kept = xSections(clipped.text);
    expect(kept.ancestors).toHaveLength(8);
    expect(kept.thread.length).toBeGreaterThan(0);
    expect(kept.thread.length).toBeLessThan(10);
    expect(kept.replies).toEqual([]);
    expect(clipped.text).toContain("（已省略 15 条已加载评论）");
    const reply = xSections(readX(xList([xCell(xMain()), ...many(300, 1, "x".repeat(500))])).text);
    expect(reply.replies[0]?.split("\n")[2]).toHaveLength(400);
  });
});
