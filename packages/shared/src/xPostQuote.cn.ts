/*
 * 结构识别借鉴 Defuddle（https://github.com/kepano/defuddle，MIT，Copyright (c) 2025 Steph Ango）的
 * src/extractors/twitter.ts 与 x-article.ts：按帖子自身范围取元素、以列表项为单位收对话、由帖子 ID 算时间。
 */
export interface XPostQuote {
  readonly kind: "x-post";
  readonly title: string;
  readonly url: string;
  readonly text: string;
  readonly source: string;
  readonly fallback?: boolean;
  readonly partial?: boolean;
  readonly truncated?: boolean;
  readonly translated?: boolean;
  readonly notice?: string;
}

interface Post {
  id: string;
  handle: string;
  url: string;
  who: string;
  time: string;
  text: string;
  images: string[];
  video: boolean;
  translated: boolean;
  partial: boolean;
  ad: boolean;
  quoted: Post | null;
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
    const MAX_CHARS = 8000;
    const STATUS_LINK = 'a[href*="/status/"], a[href*="/statuses/"]';
    const USER_NAME = '[data-testid="User-Name"]';
    const CELL = '[data-testid="cellInnerDiv"]';
    const RICH_TEXT = '[data-testid="twitterArticleRichTextView"]';
    const ARTICLE_TITLE =
      '[data-testid="twitter-article-title"], [data-testid="twitterArticleTitle"]';
    const TWEET_TEXT = '[data-testid="tweetText"]';
    // 新版界面没有 data-testid，正文是唯一带 lang 的 dir=auto 块。
    const PLAIN_TEXT = 'div[dir="auto"][lang]';
    const BODY = `${TWEET_TEXT}, ${PLAIN_TEXT}, ${RICH_TEXT}, ${ARTICLE_TITLE}, [data-testid="twitterArticlePreview"]`;
    const VIDEO = 'video, [data-testid="videoPlayer"], [data-testid="videoComponent"]';
    const CARD = '[data-testid="card.wrapper"]';
    const PHOTO = 'img[src*="pbs.twimg.com/media/"]';
    const AFTER_HEADER = `${BODY}, ${VIDEO}, ${CARD}, ${PHOTO}, [data-testid^="twitterArticle"], [role="group"]`;
    const EMBED = '[data-slot="embedded-tweet-frame"], [data-testid="quoteTweet"], article';
    const BUTTON = 'button, [role="button"]';
    const TRANSLATED_RE = /显示原文|顯示原文|查看原文|Show original|原文を表示|원문 보기/i;
    const SHOW_MORE_RE = /^(?:Show more|显示更多|顯示更多|さらに表示|더 보기)$/i;
    const AD_RE = /^(?:Ad|Promoted|广告|推广|廣告|推廣|プロモーション|광고)$/i;
    const BLOCK_RE = /^(?:P|LI|H[1-6]|PRE|BLOCKQUOTE|ARTICLE)$/;
    const URL_TEXT_RE = /^(?:https?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+(?:[/?#:]\S*)?…?)$/i;

    function all(root: ParentNode, selector: string): Element[] {
      return Array.prototype.slice.call(root.querySelectorAll(selector));
    }

    function singleLine(value: string): string {
      return value.replace(/\s+/g, " ").trim();
    }

    function label(node: Element): string {
      return singleLine(node.textContent || "");
    }

    function toUrl(raw: string | null | undefined): URL | null {
      try {
        return raw ? new URL(raw, url.origin) : null;
      } catch {
        return null;
      }
    }

    function parseStatus(raw: string | null | undefined) {
      const parsed = toUrl(raw);
      const parts = parsed && match(parsed) ? STATUS_PATH.exec(parsed.pathname) : null;
      return parts?.[2] ? { id: parts[2], handle: parts[1] || "" } : null;
    }

    function statusUrl(status: { id: string; handle: string }): string {
      return "https://x.com/" + (status.handle || "i") + "/status/" + status.id;
    }

    function isShowMore(node: Element): boolean {
      if (node.getAttribute("data-testid") === "tweet-text-show-more-link") return true;
      if (!SHOW_MORE_RE.test(label(node))) return false;
      return node.closest(BUTTON) === node || parseStatus(node.getAttribute("href")) !== null;
    }

    function linkText(link: Element, shown: string): string {
      const text = shown.trim();
      const raw = link.getAttribute("href") || "";
      const target = toUrl(raw);
      if (!text || !target || /^[@#$]/.test(text) || !/^https?:$/.test(target.protocol)) {
        return shown;
      }
      const short = target.hostname === "t.co";
      if (!URL_TEXT_RE.test(text)) return shown.replace(/\s*$/, (end) => ` (${target.href})` + end);
      if (/(?:…|\.\.\.)$/.test(text)) return short ? `${text} (${target.href})` : target.href;
      // 长文会把 NOTES.md 这类文件名误链成 //NOTES.md，显示文字才是原文。
      return short || !/^https?:/i.test(raw) ? shown : target.href;
    }

    function textOf(root: Element, divIsBlock = false): string {
      let out = "";
      const breakLine = () => {
        if (out && !/\n$/.test(out)) out += "\n";
      };
      const walk = (node: Node) => {
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.nodeType === 3) out += child.nodeValue || "";
          if (child.nodeType !== 1) continue;
          const element = child as Element;
          const tag = element.tagName.toUpperCase();
          if (/^(?:SCRIPT|STYLE|TIME)$/.test(tag) || element.hasAttribute("hidden")) continue;
          if (element.closest(BUTTON + ', [role="group"]') === element || isShowMore(element)) {
            continue;
          }
          if (tag === "BR") {
            out += "\n";
          } else if (tag === "IMG") {
            const src = element.getAttribute("src") || "";
            if (src.indexOf("pbs.twimg.com/") < 0) out += element.getAttribute("alt") || "";
          } else if (tag === "A") {
            const start = out.length;
            walk(element);
            out = out.slice(0, start) + linkText(element, out.slice(start));
          } else {
            const block =
              BLOCK_RE.test(tag) ||
              element.hasAttribute("data-block") ||
              (divIsBlock && tag === "DIV");
            if (block) breakLine();
            walk(element);
            if (block) breakLine();
          }
        }
      };
      walk(root);
      return out.replace(/\r\n?/g, "\n").trim();
    }

    /** 帖子里嵌着的其他帖子，只取最外层。 */
    function embeddedPosts(root: Element): Element[] {
      const found: Element[] = [];
      all(root, EMBED + ', div[role="link"]').forEach((node) => {
        if (found.some((frame) => frame.contains(node))) return;
        const hints = [USER_NAME, TWEET_TEXT, "time", STATUS_LINK].join(", ");
        if (node.closest(EMBED) === node || node.querySelector(hints)) found.push(node);
      });
      return found;
    }

    function ownScope(root: Element) {
      const frames = embeddedPosts(root);
      const own = (selector: string) =>
        all(root, selector).filter((node) => !frames.some((frame) => frame.contains(node)));
      const inBody = (node: Element) => {
        const body = node.closest(BODY);
        return body !== null && body !== root && root.contains(body);
      };
      return { frames, own, inBody };
    }

    /** 帖子自己的状态链接：先看带时间的，再看不带后缀的，最后看图片等子链接。同层指向多个帖子就不认。 */
    function readStatus(root: Element) {
      const { own, inBody } = ownScope(root);
      const links = own(STATUS_LINK).filter(
        (link) =>
          !inBody(link) && !link.closest(CARD) && parseStatus(link.getAttribute("href")) !== null,
      );
      const timed = links.filter((link) => link.querySelector("time") !== null);
      const exact = links.filter((link) =>
        /\/status(?:es)?\/\d+\/?(?:[?#]|$)/.test(link.getAttribute("href") || ""),
      );
      const layer = timed.length > 0 ? timed : exact.length > 0 ? exact : links;
      const found = layer.map((link) => parseStatus(link.getAttribute("href")));
      const first = found[0];
      if (!first || found.some((status) => status?.id !== first.id)) return null;
      return found.find((status) => status?.handle) || first;
    }

    function readAuthor(own: (selector: string) => Element[], handle: string): string {
      const withoutHandle = (value: string) => {
        const name = singleLine(value).replace(/[\s·]+$/, "");
        const tail = "@" + handle;
        const cut = name.length - tail.length;
        return handle && name.slice(cut).toLowerCase() === tail.toLowerCase()
          ? name.slice(0, cut).trim()
          : name;
      };
      const box = own(USER_NAME)[0];
      for (const link of own("a")) {
        if (box && !box.contains(link)) continue;
        const profile = /^\/([A-Za-z0-9_]{1,15})\/?$/.exec(link.getAttribute("href") || "")?.[1];
        if (!profile || (handle && profile.toLowerCase() !== handle.toLowerCase())) continue;
        if (!box && link.closest(BODY)) continue;
        const name = withoutHandle(textOf(link));
        if (name) return name;
      }
      return box ? withoutHandle(textOf(box, true)) : "";
    }

    function readTime(own: (selector: string) => Element[], id: string): string {
      const times = own("time[datetime]");
      const node = times.find((time) => time.closest(STATUS_LINK) !== null) || times[0];
      const stamp = node?.getAttribute("datetime");
      if (stamp) return stamp;
      // 帖子 ID 是 snowflake，高位是发布时间；早期的短 ID 不带时间。
      return id.length < 15
        ? ""
        : // oxlint-disable-next-line effecttsgo/global-date -- 函数要序列化注入网页，不能引用 Effect。
          new Date(Math.floor(Number(id) / 4194304) + 1288834974657).toISOString();
    }

    function readImages(own: (selector: string) => Element[]): string[] {
      const urls: string[] = [];
      own(PHOTO).forEach((img) => {
        const parsed = toUrl(img.getAttribute("src"));
        parsed?.searchParams.set("name", "large");
        if (parsed && urls.indexOf(parsed.href) < 0) urls.push(parsed.href);
      });
      return urls;
    }

    function readPost(
      root: Element,
      status: { id: string; handle: string } | null,
      withQuote = true,
    ): Post {
      const { frames, own, inBody } = ownScope(root);
      const id = status?.id || "";
      const handle = status?.handle || "";

      const rich = own(RICH_TEXT)[0];
      const preview = rich ? undefined : own('[data-testid^="twitterArticle"]')[0];
      const plain = own(TWEET_TEXT)[0] || (rich ? undefined : own(PLAIN_TEXT)[0]);
      const title = rich && own(ARTICLE_TITLE)[0];
      const text = [plain, title, rich, preview]
        .map((node) => (node ? textOf(node, node === preview) : ""))
        .filter(Boolean)
        .join("\n\n");

      let ad = false;
      for (const node of own("*")) {
        if (node.closest(AFTER_HEADER) === node) break;
        if (AD_RE.test(label(node)) && !node.closest("a, " + USER_NAME)) ad = true;
      }

      const frame = withQuote ? frames.find((node) => !inBody(node)) : undefined;
      return {
        id,
        handle,
        url: status ? statusUrl(status) : "",
        who: [readAuthor(own, handle), handle && "@" + handle].filter(Boolean).join(" "),
        time: readTime(own, id),
        text,
        images: readImages(own),
        video: own(VIDEO).length > 0,
        translated: own(BUTTON).some((node) => !inBody(node) && TRANSLATED_RE.test(label(node))),
        partial: preview !== undefined || own("a, " + BUTTON).some(isShowMore),
        ad,
        quoted: frame
          ? readPost(
              frame.querySelector("article") || frame,
              parseStatus(frame.getAttribute("data-href")) || readStatus(frame),
              false,
            )
          : null,
      };
    }

    const articles = all(doc, "article").filter(
      (article) => !article.parentElement?.closest(EMBED),
    );

    function hasSize(node: Element): boolean {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    }
    const hasLayout = articles.some(hasSize);

    function hiddenWithin(node: Element, end: Element | null): boolean {
      for (let at: Element | null = node; at && at !== end; at = at.parentElement) {
        if (at.hasAttribute("hidden") || at.getAttribute("aria-hidden") === "true") return true;
        if (/display:\s*none|visibility:\s*hidden/i.test(at.getAttribute("style") || "")) {
          return true;
        }
      }
      return false;
    }

    function isVisible(article: Element): boolean {
      return !hiddenWithin(article, null) && (!hasLayout || hasSize(article));
    }

    /** 帖子所在的对话列表：旧版是虚拟列表单元格，新版是 li。 */
    function listItem(article: Element): Element | null {
      return article.closest(CELL) || article.closest("li");
    }

    function orderedItems(item: Element): Element[] {
      const isCell = item.closest(CELL) === item;
      const items: Element[] = Array.prototype.slice
        .call(item.parentElement?.children || [])
        .filter((node: Element) =>
          isCell ? node.closest(CELL) === node : node.tagName.toUpperCase() === "LI",
        );
      const byStyle = (node: Element) => {
        const y = /translateY\((-?[\d.]+)px\)/.exec(node.getAttribute("style") || "")?.[1];
        return y === undefined ? null : Number(y);
      };
      const byRect = (node: Element) => (hasSize(node) ? node.getBoundingClientRect().top : null);
      // 虚拟列表的 DOM 顺序不等于显示顺序；取不到位置的单元格无法判断先后，不收。
      const position = [byStyle, byRect].find((read) => items.some((node) => read(node) !== null));
      if (!position) return items;
      return items
        .map((node) => ({ node, at: position(node) }))
        .filter((entry): entry is { node: Element; at: number } => entry.at !== null)
        .sort((a, b) => a.at - b.at)
        .map((entry) => entry.node);
    }

    /** 推荐区的标题是独立一格；排序按钮、分隔线和隐藏标题不算。 */
    function isSectionTitle(item: Element, end: Element | null): boolean {
      return all(item, 'h1, h2, h3, [role="heading"]').some(
        (node) => !hiddenWithin(node, end) && !node.closest("a, " + BUTTON) && textOf(node) !== "",
      );
    }

    function readContext(focus: Element, main: Post) {
      const item = listItem(focus);
      const list = item?.parentElement;
      // 从信息流点进帖子的过渡瞬间，主帖仍是流里可点的一条，前后都是无关帖子。
      const inFeed =
        focus.getAttribute("tabindex") === "0" ||
        focus.parentElement?.closest('div[role="link"]') != null;
      if (!item || !list || inFeed) return null;
      const items = orderedItems(item);
      const mainIndex = items.indexOf(item);
      if (mainIndex < 0) return null;

      const listHidden = hiddenWithin(list, null);
      const seen = [main.id];
      const context = { ancestors: [] as Post[], thread: [] as Post[], replies: [] as Post[] };
      let inThread = main.handle !== "";
      for (let index = 0; index < items.length; index += 1) {
        const current = items[index];
        if (!current || index === mainIndex) continue;
        const before = index < mainIndex;
        const posts = articles.filter(
          (article) =>
            current.contains(article) &&
            (listHidden ? !hiddenWithin(article, list) : isVisible(article)),
        );
        if (posts.length === 0 && isSectionTitle(current, listHidden ? list : null)) {
          if (!before) break;
          context.ancestors = [];
        }
        for (const article of posts) {
          const status = readStatus(article);
          const post = readPost(article, status);
          if (post.ad) continue;
          const sameAuthor = post.handle.toLowerCase() === main.handle.toLowerCase();
          if (!before && !sameAuthor) inThread = false;
          if (!status || seen.indexOf(status.id) >= 0) continue;
          seen.push(status.id);
          if (before) context.ancestors.push(post);
          else if (inThread) context.thread.push(post);
          else context.replies.push(post);
        }
      }
      return context;
    }

    function cut(value: string, max: number): string {
      const code = value.charCodeAt(max - 1);
      return value.slice(0, Math.max(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max));
    }

    function clip(value: string, max: number): string {
      if (value.length <= max) return value;
      const suffix = max > 20 ? "…（已截断）" : "…";
      return cut(value, max - suffix.length) + suffix;
    }

    function contentLines(post: Post, text: string): string[] {
      const extra = post.images.length - 4;
      return [
        text,
        post.partial ? "（正文可能不全）" : "",
        ...post.images.slice(0, 4),
        extra > 0 ? "（另有 " + extra + " 张图片未列出）" : "",
        post.video ? "[含视频]" : "",
      ].filter(Boolean);
    }

    function postLines(post: Post, limit: number, quoteLimit: number): string[] {
      const byline = [post.who || "未知作者", post.time].filter(Boolean).join(" · ");
      return [
        byline,
        "链接：" + (post.url || "未取到链接"),
        ...contentLines(post, clip(post.text, limit)),
        ...(post.quoted ? quoteLines(post.quoted, quoteLimit) : []),
      ];
    }

    function quoteLines(post: Post, limit: number): string[] {
      const [byline, ...rest] = postLines(post, limit, 0);
      return ["引用的帖子：" + byline, ...rest];
    }

    function formatPost(
      post: Post,
      context: ReturnType<typeof readContext>,
      isDetail: boolean,
    ): XPostQuote {
      const empty = !post.text && post.images.length === 0 && !post.video && !post.quoted;
      const sections = [
        { name: "上级帖", limit: 1200, max: 8, posts: context?.ancestors || [] },
        { name: "作者续帖", limit: 1200, max: 10, posts: context?.thread || [] },
        { name: "已加载评论", limit: 400, max: 12, posts: context?.replies || [] },
      ].map((section) => ({ ...section, keep: Math.min(section.max, section.posts.length) }));
      const hasContext = sections.some((section) => section.posts.length > 0);
      let mainText = post.text;
      let quoteLimit = post.quoted?.text.length || 0;
      let contextNote = isDetail && !context ? "未取到上下文：页面上没有可确认的对话列表。" : "";

      const render = () => {
        const parts = [
          [
            (isDetail ? "主帖链接：" : "帖子链接：") + post.url,
            "作者：" + (post.who || "未知作者"),
            post.time ? "时间：" + post.time : "",
          ]
            .filter(Boolean)
            .join("\n"),
          contentLines(post, empty ? "（主帖正文未取到）" : mainText).join("\n"),
          post.quoted ? quoteLines(post.quoted, quoteLimit).join("\n") : "",
          sections.some(({ keep }) => keep > 0) ? "以下仅含页面当前已加载的内容。" : "",
          contextNote,
        ];
        sections.forEach(({ name, limit, posts, keep }) => {
          // 裁上级帖时留住串首，再留离主帖最近的几条。
          const kept =
            name === "上级帖" && keep > 0
              ? posts.slice(0, 1).concat(posts.slice(posts.length - keep + 1))
              : posts.slice(0, keep);
          if (keep > 0) parts.push(name + "（按页面顺序）：");
          kept.forEach((entry, index) => {
            parts.push("[" + (index + 1) + "] " + postLines(entry, limit, 300).join("\n"));
          });
          if (keep < posts.length) parts.push(`（已省略 ${posts.length - keep} 条${name}）`);
        });
        return parts.filter(Boolean).join("\n\n");
      };

      let text = render();
      for (const section of sections.slice().reverse()) {
        while (text.length > MAX_CHARS && section.keep > 0) {
          section.keep -= 1;
          text = render();
        }
      }
      if (text.length > MAX_CHARS && quoteLimit > 0) {
        quoteLimit = Math.max(1, quoteLimit - (text.length - MAX_CHARS));
        text = render();
      }
      if (text.length > MAX_CHARS && contextNote) {
        contextNote = "";
        text = render();
      }
      const truncated = text.length > MAX_CHARS;
      if (truncated) {
        const note = "\n（主帖正文已截断）";
        mainText = cut(mainText, mainText.length - (text.length - MAX_CHARS) - note.length) + note;
        text = render();
      }

      const excerpt = singleLine(post.text);
      const notice = [
        post.translated ? "页面显示为机翻" : "",
        post.partial ? "正文可能不全" : "",
        empty ? "主帖正文未取到" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        kind: "x-post",
        title: post.who
          ? post.who + (excerpt ? ": " + excerpt : " 的帖子")
          : singleLine(doc.title || "") || post.url,
        url: post.url,
        text,
        source: post.translated ? "X 页面机翻" : "X",
        translated: post.translated,
        partial: post.partial || empty,
        ...(truncated ? { truncated } : {}),
        ...(empty && !hasContext ? { fallback: true } : {}),
        ...(notice ? { notice } : {}),
      };
    }

    const pageStatus = parseStatus(url.href);
    const pageTitle = singleLine(doc.title || "") || url.hostname;

    if (pageStatus) {
      const copies = articles.filter((article) => readStatus(article)?.id === pageStatus.id);
      const visible = copies.filter(isVisible);
      let main = visible.find((article) => listItem(article) !== null) || visible[0];
      let focus = main;
      // 新版先把整段对话放在隐藏的 ul 里，可见主帖在列表外。页面另有可见列表时，它可能是上一页留下的。
      if (!main || !listItem(main)) {
        const spare = copies.find((article) => {
          const list = article.closest(CELL) ? null : article.closest("li")?.parentElement;
          return list && hiddenWithin(list, null) && !hiddenWithin(article, list);
        });
        if (spare && !articles.some((article) => listItem(article) && isVisible(article))) {
          focus = spare;
          main = main || spare;
        }
      }
      if (main && focus) {
        const status = readStatus(main);
        const handle = status?.handle || pageStatus.handle;
        const post = readPost(main, { id: pageStatus.id, handle });
        return formatPost(post, readContext(focus, post), true);
      }
      const notice = "主帖已不在页面上，未取到内容，请回到主帖再引用";
      return {
        kind: "x-post",
        title: pageTitle,
        url: statusUrl(pageStatus),
        text: "主帖链接：" + statusUrl(pageStatus) + "\n\n" + notice,
        source: "X",
        partial: true,
        fallback: true,
        notice,
      };
    }

    // 非详情页（如主页时间线）：选取视口内最靠上的可见帖子。
    const viewportHeight = doc.defaultView?.innerHeight || 800;
    const candidates = articles
      .filter(isVisible)
      .map((article, index) => {
        const rect = article.getBoundingClientRect();
        const offscreen = hasLayout && (rect.bottom <= 0 || rect.top >= viewportHeight);
        const score = (rect.top >= -24 ? 0 : 10_000) + Math.abs(rect.top);
        return { article, offscreen, score: hasLayout ? score : index };
      })
      .filter((candidate) => !candidate.offscreen)
      .sort((a, b) => a.score - b.score);
    for (const { article } of candidates) {
      const status = readStatus(article);
      if (status) return formatPost(readPost(article, status), null, false);
    }

    return {
      kind: "x-post",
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
