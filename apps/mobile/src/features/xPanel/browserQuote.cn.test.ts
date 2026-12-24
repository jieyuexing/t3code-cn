import { ReviewCommentContextRecord } from "@t3tools/contracts/composerContext";
import { formatQuoteForProvider, webQuoteDisplay } from "@t3tools/shared/composerQuote";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { buildQuoteContext, parsePageQuote } from "./browserQuote.cn";

const isQuoteRecord = Schema.is(ReviewCommentContextRecord);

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
    expect(parsePageQuote({ kind: "selection", title: "T", text: "hi" }, page)).toEqual({
      kind: "selection",
      title: "T",
      url: "https://example.com/a",
      text: "hi",
    });
    expect(parsePageQuote({ kind: "page", text: "" }, page).kind).toBe("link");
  });
});
