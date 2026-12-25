export interface XPostQuote {
  readonly kind: "x-post";
  readonly title: string;
  readonly url: string;
  readonly text: string;
  readonly source: string;
  readonly fallback?: boolean;
  readonly partial?: boolean;
  readonly translated?: boolean;
  readonly notice?: string;
}

interface QuotedPost {
  url: string;
  author: string;
  handle: string;
  text: string;
  images: string[];
  video: boolean;
}

/** 桌面端直接调用，WebView 使用同一函数生成的静态脚本。函数保持自包含。 */
export function createXPostExtractor() {
  const STATUS_PATH =
    /^\/(?:i\/(?:web\/)?status|([A-Za-z0-9_]{1,15})\/status(?:es)?)\/(\d{1,25})(?:\/|$)/;

  function xOrigin(href: string): string | null {
    const authority = /^(https?:\/\/(?:[a-z0-9-]+\.)*(?:x\.com|twitter\.com)(?::\d+)?)(?=[/?#]|$)/i;
    return authority.exec(href)?.[1]?.toLowerCase() ?? null;
  }

  function match(url: URL): boolean {
    return xOrigin(url.href) !== null;
  }

  function statusId(url: URL): string | undefined {
    return STATUS_PATH.exec(url.pathname)?.[2];
  }

  function extract(doc: Document, url: URL): XPostQuote {
    const STATUS_LINK = 'a[href*="/status/"], a[href*="/statuses/"]';
    const TWEET_TEXT = '[data-testid="tweetText"]';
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
        if (!match(parsed)) return null;
        const parts = STATUS_PATH.exec(parsed.pathname);
        if (!parts || !parts[2]) return null;
        const handle = parts[1] || "";
        return {
          id: parts[2],
          handle,
          url: "https://x.com/" + (handle || "i") + "/status/" + parts[2],
        };
      } catch {
        return null;
      }
    }

    function quoteBlocks(article: Element): Element[] {
      const blocks: Element[] = [];
      all(article, "time, " + STATUS_LINK).forEach((node) => {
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
      return all(root, selector).filter(
        (node) =>
          (root.tagName !== "ARTICLE" || node.closest("article") === root) &&
          !skip.some((block) => block.contains(node)),
      );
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

    const articles = all(doc, "article").filter(
      (article) => !article.parentElement?.closest('article, [data-testid="quoteTweet"]'),
    );

    function readArticle(article: Element, useUntimedLinks = false) {
      const blocks = quoteBlocks(article);
      const ownLinks = pick(article, STATUS_LINK, blocks);
      const timeLinks = ownLinks.filter((link) => link.querySelector("time") !== null);
      // 没有时间链接的详情主帖仍可能有媒体或展开入口。正文中提到的帖子不参与识别。
      if (useUntimedLinks && timeLinks.length > 0) return null;
      const links = useUntimedLinks
        ? ownLinks.filter((link) => !link.closest(TWEET_TEXT))
        : timeLinks;
      const ids: string[] = [];
      const linksById: Record<string, Element> = {};
      links.forEach((link) => {
        const status = parseStatus(link.getAttribute("href") || "");
        if (status && ids.indexOf(status.id) < 0) {
          ids.push(status.id);
          linksById[status.id] = link;
        }
      });

      if (ids.length !== 1 || !ids[0]) return null;

      const mainId = ids[0];
      const canonical = parseStatus(linksById[mainId]?.getAttribute("href"));
      if (!canonical) return null;
      const user = readUser(article, blocks);
      if (
        useUntimedLinks &&
        (!user.handle ||
          (canonical.handle && user.handle.toLowerCase() !== canonical.handle.toLowerCase()))
      ) {
        return null;
      }
      const handle = user.handle || canonical.handle;
      const author = user.displayName;
      const bodyNode = pick(article, TWEET_TEXT, blocks)[0];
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

      let quoted: QuotedPost | null = null;
      const quoteBlock = blocks[0];
      if (quoteBlock) {
        const qLink = quoteBlock.querySelector(STATUS_LINK);
        const qStatus = parseStatus(qLink ? qLink.getAttribute("href") : "");
        const qUser = readUser(quoteBlock, []);
        const qBody = quoteBlock.querySelector(TWEET_TEXT);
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
        ...(sections.length === 0 ? { fallback: true } : {}),
        ...(notices.length > 0 ? { notice: notices.join(" · ") } : {}),
      };
    }

    const pageStatus = parseStatus(url.href);
    const pageTitle = cleanSingleLine(doc.title || "") || url.hostname;

    if (pageStatus) {
      for (const article of articles) {
        const post = readArticle(article);
        if (post && post.statusId === pageStatus.id) {
          return formatPostResult(post);
        }
      }
      const untimedMatches = articles
        .map((article) => readArticle(article, true))
        .filter(
          (post) =>
            post?.statusId === pageStatus.id &&
            (!pageStatus.handle || post.handle.toLowerCase() === pageStatus.handle.toLowerCase()),
        );
      const untimed = untimedMatches[0];
      if (untimedMatches.length === 1 && untimed) return formatPostResult(untimed);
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
      const post = readArticle(candidate.article);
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
  }

  return { id: "x-post", match, xOrigin, statusId, extract };
}
