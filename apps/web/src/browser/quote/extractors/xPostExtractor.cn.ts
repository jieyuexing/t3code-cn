/* oxlint-disable t3code/no-untranslated-copy -- fork-only X site extractor labels */
import type { PageExtractor } from "../types.cn";

/**
 * X / Twitter 站点提取器。
 * match 与 extract 保持完全自包含，可直接序列化进 <webview>.executeJavaScript 运行。
 */
export const xPostExtractor: PageExtractor = {
  id: "x-post",
  match: (url) => {
    const host = url.hostname.toLowerCase();
    return (
      host === "x.com" ||
      host.endsWith(".x.com") ||
      host === "twitter.com" ||
      host.endsWith(".twitter.com")
    );
  },
  extract: (doc, url) => {
    const STATUS_PATH =
      /^\/(?:([A-Za-z0-9_]{1,15})\/status(?:es)?|i\/web\/status|i\/status)\/(\d{1,25})(?:\/|$)/;
    const TRANSLATED_RE = /显示原文|顯示原文|查看原文|Show original|原文を表示|원문 보기/i;
    const SHOW_MORE_RE = /^(?:Show more|显示更多|顯示更多|さらに表示|더 보기)$/i;

    function all(root: ParentNode, selector: string): Element[] {
      return Array.prototype.slice.call(root.querySelectorAll(selector));
    }

    function textOf(root: Element): string {
      let out = "";
      const walk = (node: Node) => {
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.nodeType === 3) {
            out += child.nodeValue || "";
          } else if (child.nodeName === "IMG") {
            out += (child as Element).getAttribute("alt") || "";
          } else if (child.nodeName === "BR") {
            out += "\n";
          } else if (child.nodeType === 1) {
            walk(child);
          }
        }
      };
      walk(root);
      return out.replace(/\r\n?/g, "\n").trim();
    }

    function cleanSingleLine(value: string): string {
      return value.replace(/\s+/g, " ").trim();
    }

    function parseStatus(raw: string | null | undefined) {
      if (!raw) return null;
      try {
        const parsed = new URL(raw, url.origin);
        const host = parsed.hostname.toLowerCase();
        if (
          host !== "x.com" &&
          !host.endsWith(".x.com") &&
          host !== "twitter.com" &&
          !host.endsWith(".twitter.com")
        ) {
          return null;
        }
        const match = STATUS_PATH.exec(parsed.pathname);
        if (!match || !match[2]) return null;
        const handle = match[1] || "";
        return {
          id: match[2],
          handle,
          url: "https://x.com/" + (handle || "i") + "/status/" + match[2],
        };
      } catch {
        return null;
      }
    }

    function quoteBlocks(article: Element): Element[] {
      const blocks: Element[] = [];
      all(article, 'time, a[href*="/status/"]').forEach((node) => {
        const block = node.parentElement ? node.parentElement.closest('div[role="link"]') : null;
        if (block && block !== article && article.contains(block) && blocks.indexOf(block) < 0) {
          blocks.push(block);
        }
      });
      all(article, '[data-testid="quoteTweet"]').forEach((block) => {
        if (block !== article && article.contains(block) && blocks.indexOf(block) < 0) {
          blocks.push(block);
        }
      });
      return blocks;
    }

    function pick(root: Element, selector: string, skip: Element[]): Element[] {
      return all(root, selector).filter((node) => !skip.some((block) => block.contains(node)));
    }

    function extractImages(root: Element, skip: Element[]): string[] {
      const urls: string[] = [];
      pick(root, 'img[src*="pbs.twimg.com/media/"], [data-testid="tweetPhoto"] img', skip).forEach(
        (img) => {
          const src = img.getAttribute("src") || "";
          if (!src) return;
          try {
            const parsed = new URL(src, url.origin);
            if (parsed.hostname === "pbs.twimg.com" && /^\/media\//.test(parsed.pathname)) {
              parsed.searchParams.set("name", "large");
            }
            if (urls.indexOf(parsed.href) < 0) urls.push(parsed.href);
          } catch {}
        },
      );
      return urls.slice(0, 4);
    }

    function hasVideo(root: Element, skip: Element[]): boolean {
      return (
        pick(root, 'video, [data-testid="videoPlayer"], [data-testid="videoComponent"]', skip)
          .length > 0
      );
    }

    function readUser(root: Element, skip: Element[]) {
      const box = pick(root, '[data-testid="User-Name"]', skip)[0];
      if (!box) return { displayName: "", handle: "" };
      const rawText = textOf(box);
      const handleMatch = /@([A-Za-z0-9_]{1,15})/.exec(rawText);
      const handle = handleMatch && handleMatch[1] ? handleMatch[1] : "";
      const atIdx = rawText.indexOf("@");
      const displayName = cleanSingleLine(atIdx > 0 ? rawText.slice(0, atIdx) : rawText);
      return { displayName, handle };
    }

    const articles = all(doc, "article");

    function ownTimeLinks(article: Element, skip: Element[]): Element[] {
      return pick(article, 'a[href*="/status/"]', skip).filter(
        (link) => link.querySelector("time") !== null,
      );
    }

    function firstUnlinkedArticle(): Element | null {
      for (let i = 0; i < articles.length; i += 1) {
        const candidate = articles[i];
        if (!candidate) continue;
        const blocks = quoteBlocks(candidate);
        if (ownTimeLinks(candidate, blocks).length === 0) return candidate;
      }
      return null;
    }

    function readArticle(article: Element, fallbackPageStatusId: string) {
      const blocks = quoteBlocks(article);
      const ids: string[] = [];
      const linksById: Record<string, Element> = {};
      ownTimeLinks(article, blocks).forEach((link) => {
        const status = parseStatus(link.getAttribute("href") || "");
        if (status && ids.indexOf(status.id) < 0) {
          ids.push(status.id);
          linksById[status.id] = link;
        }
      });

      if (ids.length === 0 && fallbackPageStatusId && article === firstUnlinkedArticle()) {
        ids.push(fallbackPageStatusId);
      }
      if (ids.length !== 1 || !ids[0]) return null;

      const mainId = ids[0];
      const mainLink = linksById[mainId];
      const canonical = parseStatus(
        mainLink ? mainLink.getAttribute("href") : "/i/status/" + mainId,
      ) || {
        id: mainId,
        handle: "",
        url: "https://x.com/i/status/" + mainId,
      };
      const user = readUser(article, blocks);
      const handle = user.handle || canonical.handle;
      const author = user.displayName;
      const bodyNode = pick(article, '[data-testid="tweetText"]', blocks)[0];
      const text = bodyNode ? textOf(bodyNode) : "";
      const images = extractImages(article, blocks);
      const video = hasVideo(article, blocks);
      const controls = pick(
        article,
        'a, button, [role="button"], [role="link"], span',
        blocks,
      ).filter((node) => !node.closest('[role="group"]'));
      const translated = controls.some((node) =>
        TRANSLATED_RE.test((node.textContent || "").trim()),
      );
      const partial =
        pick(
          article,
          '[data-testid="tweet-text-show-more-link"], [data-testid^="twitterArticle"]',
          blocks,
        ).length > 0 || controls.some((node) => SHOW_MORE_RE.test((node.textContent || "").trim()));

      let quoted: {
        url: string;
        author: string;
        handle: string;
        text: string;
        images: string[];
        video: boolean;
      } | null = null;
      const quoteBlock = blocks[0];
      if (quoteBlock) {
        const qLink = quoteBlock.querySelector('a[href*="/status/"]');
        const qStatus = parseStatus(qLink ? qLink.getAttribute("href") : "");
        const qUser = readUser(quoteBlock, []);
        const qBody = quoteBlock.querySelector('[data-testid="tweetText"]');
        const qImages = extractImages(quoteBlock, []);
        const qVideo = hasVideo(quoteBlock, []);
        const qText = qBody ? textOf(qBody) : "";
        if (qStatus || qText || qImages.length > 0 || qVideo) {
          quoted = {
            url: qStatus ? qStatus.url : "",
            author: qUser.displayName,
            handle: qUser.handle || (qStatus ? qStatus.handle : ""),
            text: qText,
            images: qImages,
            video: qVideo,
          };
        }
      }

      return {
        statusId: mainId,
        url: handle ? "https://x.com/" + handle + "/status/" + mainId : canonical.url,
        author,
        handle,
        text,
        images,
        video,
        translated,
        partial,
        quoted,
      };
    }

    function formatPostResult(post: NonNullable<ReturnType<typeof readArticle>>) {
      const who = [post.author, post.handle ? "@" + post.handle : ""].filter(Boolean).join(" ");
      const excerpt = cleanSingleLine(post.text);
      const title = who
        ? excerpt
          ? who + ": " + excerpt
          : who + " 的帖子"
        : cleanSingleLine(doc.title || "") || post.url;

      const mediaLines: string[] = [];
      if (post.images.length > 0) {
        mediaLines.push("[含 " + post.images.length + " 张图片]");
      }
      if (post.video) {
        mediaLines.push("[含视频]");
      }

      const mainParts = [post.text];
      if (post.partial) mainParts.push("（正文可能不全）");
      for (let i = 0; i < mediaLines.length; i += 1) {
        const line = mediaLines[i];
        if (line) mainParts.push(line);
      }
      const sections: string[] = [];
      const mainSection = mainParts.filter(Boolean).join("\n");
      if (mainSection) sections.push(mainSection);

      if (post.quoted) {
        const q = post.quoted;
        const qWho = [q.author, q.handle ? "@" + q.handle : ""].filter(Boolean).join(" ");
        const qHead = "引用的帖子：" + [qWho, q.url].filter(Boolean).join(" ");
        const qMedia: string[] = [];
        if (q.images.length > 0) qMedia.push("[含 " + q.images.length + " 张图片]");
        if (q.video) qMedia.push("[含视频]");
        const qSection = [qHead, q.text].concat(qMedia).filter(Boolean).join("\n");
        if (qSection) sections.push(qSection);
      }

      const finalText = sections.join("\n\n") || post.url;
      const notices: string[] = [];
      if (post.translated) notices.push("页面显示为机翻");
      if (post.partial) notices.push("正文可能不全");

      return {
        kind: "x-post" as const,
        title,
        url: post.url,
        text: finalText,
        source: post.translated ? "X 页面机翻" : "X",
        translated: post.translated,
        partial: post.partial,
        ...(notices.length > 0 ? { notice: notices.join(" · ") } : {}),
      };
    }

    const pageStatus = parseStatus(url.href);
    const pageTitle = cleanSingleLine(doc.title || "") || url.hostname;

    if (pageStatus) {
      for (let i = 0; i < articles.length; i += 1) {
        const article = articles[i];
        if (!article) continue;
        const post = readArticle(article, pageStatus.id);
        if (post && post.statusId === pageStatus.id) {
          return formatPostResult(post);
        }
      }
      return {
        kind: "x-post" as const,
        title: pageTitle,
        url: pageStatus.url,
        text: pageStatus.url,
        source: "X",
        partial: true,
        fallback: true,
        notice: "未在当前视图定位到主帖正文，仅附帖子链接",
      };
    }

    // 非详情页（如主页时间线）：选取视口内最靠上的可见帖子。
    const viewportHeight = (doc.defaultView && doc.defaultView.innerHeight) || 800;
    const hasLayoutGeometry = articles.some((article) => {
      if (typeof article.getBoundingClientRect !== "function") return false;
      const rect = article.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    });

    const candidates: Array<{ article: Element; score: number }> = [];
    for (let i = 0; i < articles.length; i += 1) {
      const article = articles[i];
      if (!article) continue;
      if (article.getAttribute("aria-hidden") === "true") continue;
      if (hasLayoutGeometry && typeof article.getBoundingClientRect === "function") {
        const rect = article.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= viewportHeight) continue;
        const score = (rect.top >= -24 ? 0 : 10_000) + Math.abs(rect.top);
        candidates.push({ article, score });
      } else {
        candidates.push({ article, score: i });
      }
    }
    candidates.sort((a, b) => a.score - b.score);

    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (!candidate) continue;
      const post = readArticle(candidate.article, "");
      if (post) return formatPostResult(post);
    }

    return {
      kind: "x-post" as const,
      title: pageTitle,
      url: url.href,
      text: url.href,
      source: "X",
      fallback: true,
      notice: "未定位到单条帖子，请点进帖子详情页或先划选文字",
    };
  },
};
