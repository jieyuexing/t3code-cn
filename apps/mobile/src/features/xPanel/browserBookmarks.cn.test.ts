import { ReviewCommentContextRecord } from "@t3tools/contracts/composerContext";
import { formatQuoteForProvider } from "@t3tools/shared/composerQuote";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_BOOKMARKS,
  findBookmark,
  parseBookmarksResponse,
  toggleBookmark,
} from "./browserBookmarks.cn";
import { buildQuoteContext, parsePageQuote } from "./browserQuote.cn";

const isQuoteRecord = Schema.is(ReviewCommentContextRecord);

describe("书签", () => {
  it("同页忽略锚点判重，收藏与取消来回切换，保留其他字段", () => {
    expect(findBookmark(DEFAULT_BOOKMARKS, "https://x.com/home#top")?.id).toBe("cn-x");
    const added = toggleBookmark(DEFAULT_BOOKMARKS, { url: "https://e.com/a#x", title: " " }, "b1");
    expect(added?.items.at(-1)).toEqual({
      id: "b1",
      title: "e.com",
      url: "https://e.com/a",
      hosts: ["e.com"],
    });
    expect(added?.items[0]).toBe(DEFAULT_BOOKMARKS.items[0]);
    expect(toggleBookmark(added!, { url: "https://e.com/a", title: "" }, "b2")).toEqual(
      DEFAULT_BOOKMARKS,
    );
    expect(toggleBookmark(DEFAULT_BOOKMARKS, { url: "about:blank", title: "" }, "b3")).toBeNull();
  });

  it("服务端回 degraded 时如实带出，坏响应返回 null", () => {
    expect(parseBookmarksResponse({ ...DEFAULT_BOOKMARKS, degraded: true })?.degraded).toBe(true);
    expect(parseBookmarksResponse({ version: 2, items: [] })).toBeNull();
  });
});

describe("网页引文", () => {
  it("读不到正文时退回链接，长正文截断且仍过合同校验", () => {
    const page = { url: "https://e.com/p", title: "页面" };
    expect(parsePageQuote({ kind: "page", text: " ", pageUrl: page.url }, page)).toEqual({
      kind: "link",
      title: "页面",
      url: "https://e.com/p",
      text: "https://e.com/p",
    });
    const record = buildQuoteContext(
      parsePageQuote(
        { kind: "selection", title: "T[1]", text: "a".repeat(9000), pageUrl: page.url },
        page,
      ),
      "q1",
    );
    expect(isQuoteRecord(record)).toBe(true);
    expect(record.sectionId).toBe("quote:q1");
    expect(record.diff.endsWith("（正文已截断）")).toBe(true);
    expect(formatQuoteForProvider(record).split("\n").slice(0, 3)).toEqual([
      "title: T[1]",
      "url: https://e.com/p",
      "source: 网页选区",
    ]);
  });
});
