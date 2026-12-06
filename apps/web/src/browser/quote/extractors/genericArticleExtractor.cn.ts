/* oxlint-disable t3code/no-untranslated-copy -- fork-only generic article extractor labels */
import type { PageExtractor } from "../types.cn";

/**
 * Defuddle 风格通用正文提取器：
 * 优先定位正文容器 -> cloneNode(true) 剔除导航/脚本/广告/隐藏噪音 -> 保留结构化标题、段落、列表、代码块与关键链接。
 */
export const genericArticleExtractor: PageExtractor = {
  id: "generic-article",
  match: () => true,
  extract: (doc, url) => {
    const NOISE_SELECTOR = [
      "script",
      "style",
      "noscript",
      "template",
      "svg",
      "iframe",
      "form",
      "nav",
      "aside",
      "footer",
      "[hidden]",
      '[aria-hidden="true"]',
      '[role="navigation"]',
      '[role="banner"]',
      '[role="contentinfo"]',
      '[role="complementary"]',
      '[role="dialog"]',
      '[aria-modal="true"]',
    ].join(", ");

    const NOISE_CLASS_ID_RE =
      /(?:^|[\s_-])(?:cookie|consent|popup|modal|banner|sidebar|navbar|nav-bar|breadcrumb|breadcrumbs|social-share|share-buttons|newsletter|subscribe|advertisement|ad-slot|adsbox|table-of-contents|toc)(?:$|[\s_-])/i;

    function cleanInline(value: string): string {
      return value.replace(/\s+/g, " ").trim();
    }

    function metaContent(selectors: string[]): string {
      for (let i = 0; i < selectors.length; i += 1) {
        const selector = selectors[i];
        if (!selector) continue;
        const el = doc.querySelector(selector);
        const content = el ? cleanInline(el.getAttribute("content") || el.textContent || "") : "";
        if (content) return content;
      }
      return "";
    }

    const ogTitle = metaContent(['meta[property="og:title"]', 'meta[name="twitter:title"]']);
    const docTitle = cleanInline(doc.title || "");
    const h1Text = cleanInline(doc.querySelector("h1")?.textContent || "");
    const title = ogTitle || docTitle || h1Text || url.hostname;

    const authorRaw = metaContent([
      'meta[name="author"]',
      'meta[property="article:author"]',
      'meta[name="twitter:creator"]',
      '[rel="author"]',
    ]);
    const author = authorRaw && authorRaw.length <= 60 ? authorRaw : "";

    function ownTextScore(el: Element): number {
      const tag = el.tagName ? el.tagName.toLowerCase() : "";
      if (
        tag === "nav" ||
        tag === "aside" ||
        tag === "footer" ||
        tag === "script" ||
        tag === "style"
      ) {
        return -1;
      }
      const totalLen = cleanInline(el.textContent || "").length;
      if (totalLen < 40) return 0;
      const links = Array.prototype.slice.call(el.querySelectorAll("a")) as Element[];
      let linkLen = 0;
      for (let i = 0; i < links.length; i += 1) {
        const link = links[i];
        if (link) linkLen += cleanInline(link.textContent || "").length;
      }
      const linkDensity = totalLen > 0 ? linkLen / totalLen : 1;
      const pCount = el.querySelectorAll("p, pre, li, blockquote, h2, h3").length;
      return (
        Math.round((totalLen - linkLen * 0.7) * (1 - Math.min(0.85, linkDensity * 0.6))) +
        pCount * 40
      );
    }

    function pickBestContainer(): Element | null {
      const preferred = Array.prototype.slice.call(
        doc.querySelectorAll('article, main, [role="main"]'),
      ) as Element[];
      let best: Element | null = null;
      let bestScore = 0;

      for (let i = 0; i < preferred.length; i += 1) {
        const el = preferred[i];
        if (!el) continue;
        const score = ownTextScore(el);
        if (score > bestScore) {
          best = el;
          bestScore = score;
        }
      }
      if (best && bestScore >= 60) return best;

      const body = doc.body || doc.documentElement;
      if (!body) return null;

      const blocks = Array.prototype.slice.call(body.querySelectorAll("section, div")) as Element[];
      for (let i = 0; i < blocks.length; i += 1) {
        const el = blocks[i];
        if (!el) continue;
        const score = ownTextScore(el);
        if (score > bestScore) {
          best = el;
          bestScore = score;
        }
      }
      return best || body;
    }

    const root = pickBestContainer();
    if (!root) {
      return {
        kind: "article",
        title,
        url: url.href,
        text: url.href,
        source: "网页正文",
        fallback: true,
        notice: "未检测到网页正文，已回退为仅引用链接",
      };
    }

    const cloned = root.cloneNode(true) as Element;

    // 1. 剔除噪音标签与隐藏容器
    const noiseNodes = Array.prototype.slice.call(
      cloned.querySelectorAll(NOISE_SELECTOR),
    ) as Element[];
    for (let i = 0; i < noiseNodes.length; i += 1) {
      const node = noiseNodes[i];
      if (node && node !== cloned && node.parentNode) {
        node.parentNode.removeChild(node);
      }
    }

    // 2. 剔除明显导航/弹窗/广告/侧栏类名的次级容器（保留根节点本身）
    const candidates = Array.prototype.slice.call(cloned.querySelectorAll("*")) as Element[];
    for (let i = 0; i < candidates.length; i += 1) {
      const node = candidates[i];
      if (!node || node === cloned || !node.parentNode) continue;
      const tag = node.tagName ? node.tagName.toLowerCase() : "";
      if (tag === "article" || tag === "main" || tag === "pre" || tag === "code") continue;
      const cls = node.getAttribute("class") || "";
      const id = node.getAttribute("id") || "";
      if (NOISE_CLASS_ID_RE.test(cls) || NOISE_CLASS_ID_RE.test(id)) {
        node.parentNode.removeChild(node);
      }
    }

    function codeLang(pre: Element): string {
      const code = pre.querySelector("code") || pre;
      const cls = (code.getAttribute("class") || "") + " " + (pre.getAttribute("class") || "");
      const match = /(?:language-|lang-)([A-Za-z0-9_+-]+)/.exec(cls);
      return match && match[1] ? match[1] : "";
    }

    function rawPreText(node: Node): string {
      let out = "";
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) out += child.nodeValue || "";
        else if (child.nodeName === "BR") out += "\n";
        else if (child.nodeType === 1) out += rawPreText(child);
      }
      return out;
    }

    function resolveHttpHref(rawHref: string | null): string | null {
      if (!rawHref) return null;
      const trimmed = rawHref.trim();
      if (!trimmed || trimmed.charAt(0) === "#" || /^javascript:/i.test(trimmed)) return null;
      try {
        const parsed = new URL(trimmed, url.href);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        return parsed.href;
      } catch {
        return null;
      }
    }

    function renderInline(node: Node): string {
      if (node.nodeType === 3) {
        return (node.nodeValue || "").replace(/\s+/g, " ");
      }
      if (node.nodeType !== 1) return "";
      const el = node as Element;
      const tag = el.tagName ? el.tagName.toLowerCase() : "";
      if (tag === "br") return "\n";
      if (tag === "code" && !el.closest("pre")) {
        const codeText = cleanInline(el.textContent || "");
        return codeText ? "`" + codeText + "`" : "";
      }
      if (tag === "a") {
        let label = "";
        for (let child = el.firstChild; child; child = child.nextSibling) {
          label += renderInline(child);
        }
        label = cleanInline(label);
        if (!label) return "";
        const href = resolveHttpHref(el.getAttribute("href"));
        if (!href || label === href) return label;
        return "[" + label + "](" + href + ")";
      }
      let out = "";
      for (let child = el.firstChild; child; child = child.nextSibling) {
        out += renderInline(child);
      }
      return out;
    }

    const blocksOut: string[] = [];
    const BLOCK_TAGS: Record<string, true> = {
      p: true,
      h1: true,
      h2: true,
      h3: true,
      h4: true,
      h5: true,
      h6: true,
      pre: true,
      blockquote: true,
      ul: true,
      ol: true,
      table: true,
      hr: true,
    };

    function hasBlockChild(el: Element): boolean {
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const cEl = child as Element;
        const tag = cEl.tagName ? cEl.tagName.toLowerCase() : "";
        if (
          BLOCK_TAGS[tag] ||
          tag === "div" ||
          tag === "section" ||
          tag === "article" ||
          tag === "main" ||
          tag === "header"
        ) {
          return true;
        }
      }
      return false;
    }

    function pushBlock(value: string) {
      const trimmed = value.replace(/[ \t]+\n/g, "\n").trim();
      if (trimmed) blocksOut.push(trimmed);
    }

    function walkBlocks(node: Node) {
      if (node.nodeType === 3) {
        const text = cleanInline(node.nodeValue || "");
        if (text) blocksOut.push(text);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      const tag = el.tagName ? el.tagName.toLowerCase() : "";

      if (tag === "pre") {
        const lang = codeLang(el);
        const code = rawPreText(el)
          .replace(/\r\n?/g, "\n")
          .replace(/^\n+|\n+$/g, "");
        if (code.trim()) {
          blocksOut.push("```" + lang + "\n" + code + "\n```");
        }
        return;
      }

      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag.charAt(1));
        const heading = cleanInline(renderInline(el));
        if (heading) {
          let prefix = "";
          for (let i = 0; i < level; i += 1) prefix += "#";
          pushBlock(prefix + " " + heading);
        }
        return;
      }

      if (tag === "blockquote") {
        const quoteText = renderInline(el).trim();
        if (quoteText) {
          const lines = quoteText
            .split("\n")
            .map((line) => "> " + line.trim())
            .join("\n");
          pushBlock(lines);
        }
        return;
      }

      if (tag === "ul" || tag === "ol") {
        const isOrdered = tag === "ol";
        const items: string[] = [];
        let index = 1;
        for (let child = el.firstChild; child; child = child.nextSibling) {
          if (child.nodeType !== 1) continue;
          const childEl = child as Element;
          if ((childEl.tagName || "").toLowerCase() !== "li") continue;
          const itemText = cleanInline(renderInline(childEl));
          if (itemText) {
            items.push((isOrdered ? index + ". " : "- ") + itemText);
            index += 1;
          }
        }
        if (items.length > 0) blocksOut.push(items.join("\n"));
        return;
      }

      if (tag === "table") {
        const rows = Array.prototype.slice.call(el.querySelectorAll("tr")) as Element[];
        const rowLines: string[] = [];
        for (let i = 0; i < rows.length; i += 1) {
          const tr = rows[i];
          if (!tr) continue;
          const cells = Array.prototype.slice.call(tr.querySelectorAll("th, td")) as Element[];
          const line = cells
            .map((cell) => cleanInline(renderInline(cell)))
            .filter(Boolean)
            .join(" | ");
          if (line) rowLines.push(line);
        }
        if (rowLines.length > 0) blocksOut.push(rowLines.join("\n"));
        return;
      }

      if (tag === "p") {
        pushBlock(renderInline(el));
        return;
      }

      if (hasBlockChild(el)) {
        for (let child = el.firstChild; child; child = child.nextSibling) {
          walkBlocks(child);
        }
        return;
      }

      pushBlock(renderInline(el));
    }

    walkBlocks(cloned);

    const bodyText = blocksOut
      .join("\n\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const source = author ? "网页正文 · " + author : "网页正文";

    if (!bodyText) {
      return {
        kind: "article",
        title,
        url: url.href,
        text: url.href,
        source: "网页正文",
        fallback: true,
        notice: "未检测到网页正文，已回退为仅引用链接",
      };
    }

    return {
      kind: "article",
      title,
      url: url.href,
      text: bodyText,
      source,
    };
  },
};
