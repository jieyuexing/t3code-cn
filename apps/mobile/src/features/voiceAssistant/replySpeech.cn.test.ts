import { describe, expect, it } from "vite-plus/test";

import {
  advanceReplyReader,
  muteReplyReader,
  NEW_REPLY_READER,
  speakableText,
  speechSegments,
  type ThreadRow,
  type ReplyReader,
} from "./replySpeech.cn";

const reply = (id: string, text: string, streaming = true): ThreadRow => ({
  id,
  reply: { text, streaming },
});
const other = (id: string): ThreadRow => ({ id, reply: null });

/** Feeds updates in order from a reader that started on a thread holding only the user's question. */
function readAll(updates: ReadonlyArray<ReadonlyArray<ThreadRow>>, start?: ReplyReader) {
  let reader = start ?? advanceReplyReader(NEW_REPLY_READER, [other("question")]).reader;
  const spoken: string[] = [];
  for (const rows of updates) {
    const next = advanceReplyReader(reader, rows);
    reader = next.reader;
    spoken.push(...next.sentences);
  }
  return { reader, spoken };
}

const sentencesOf = (text: string, final: boolean) =>
  speechSegments(text, final)
    .map((segment) => speakableText(text.slice(segment.start, segment.end)))
    .filter((sentence) => sentence !== "");

describe("sentences", () => {
  it("reads the first sentence while the rest still streams", () => {
    expect(readAll([[reply("a", "第一句。第二")]]).spoken).toEqual(["第一句。"]);
  });

  it("waits for whitespace before ending at an ASCII stop", () => {
    expect(sentencesOf("Done. Next", false)).toEqual(["Done."]);
    expect(sentencesOf("Version 1.2", false)).toEqual([]);
    expect(sentencesOf("Version 1.2", true)).toEqual(["Version 1.2"]);
  });
});

describe("code blocks and links are not read", () => {
  it("skips fenced code, including stops inside it", () => {
    const text = "先看代码。\n```ts\nconst a = b ? c : d; // 注释。\n```\n改好了。";
    expect(sentencesOf(text, true)).toEqual(["先看代码。", "改好了。"]);
  });

  it("does not read a fence that is still streaming", () => {
    expect(sentencesOf("看这里：\n``", false)).toEqual(["看这里："]);
    expect(sentencesOf("看这里：\n```py\nprint('hi!') ", false)).toEqual(["看这里："]);
  });

  it("reads a link's label but no URL, and a URL's ? does not split", () => {
    expect(
      sentencesOf("见[说明文档](https://a.dev/x?y=1)。打开 https://a.dev/p?q=2 看看。", true),
    ).toEqual(["见说明文档。", "打开 看看。"]);
  });

  it("drops images, table rules and Markdown marks", () => {
    expect(speakableText("![图](a.png)")).toBe("");
    expect(speakableText("| --- | :---: |")).toBe("");
    expect(speakableText("## **重点**：用 `vp run` 跑")).toBe("重点：用 vp run 跑");
    expect(speakableText("- [x] snake_case 保留")).toBe("snake_case 保留");
  });
});

describe("no sentence is read twice", () => {
  it("reads a reply streamed as growing full-text replacements once", () => {
    const { spoken } = readAll([
      [reply("a", "一。")],
      [reply("a", "一。二")],
      [reply("a", "一。二。")],
      [reply("a", "一。二。三", false)],
    ]);
    expect(spoken).toEqual(["一。", "二。", "三"]);
  });

  it("does not start over when a reply is rewritten shorter", () => {
    const { spoken } = readAll([
      [reply("a", "第一句。第二句。")],
      [reply("a", "第一句。")],
      [reply("a", "第一句。第三句。", false)],
    ]);
    expect(spoken).toEqual(["第一句。", "第二句。", "第三句。"]);
  });

  it("ignores a reply's text once it completed", () => {
    const { spoken } = readAll([[reply("a", "好。", false)], [reply("a", "好。补充。", false)]]);
    expect(spoken).toEqual(["好。"]);
  });
});

describe("only new replies are read", () => {
  it("leaves replies already on screen unread", () => {
    const start = advanceReplyReader(NEW_REPLY_READER, [reply("old", "旧回复。", false)]);
    expect(start.sentences).toEqual([]);
    const rows = [reply("old", "旧回复。", false), other("ask"), reply("new", "新。", false)];
    expect(readAll([rows], start.reader).spoken).toEqual(["新。"]);
  });

  it("does not read older history loaded above, which shifts every position", () => {
    const start = advanceReplyReader(NEW_REPLY_READER, [other("q"), reply("b", "b。", false)]);
    const { spoken } = readAll(
      [
        [
          reply("h1", "更早一。", false),
          reply("h2", "更早二。", false),
          other("q"),
          reply("b", "b。", false),
        ],
        [
          reply("h1", "更早一。", false),
          other("q"),
          reply("b", "b。", false),
          reply("c", "新回复。"),
        ],
      ],
      start.reader,
    );
    expect(spoken).toEqual(["新回复。"]);
  });

  it("continues a reply streaming at the start from its unfinished sentence", () => {
    const start = advanceReplyReader(NEW_REPLY_READER, [reply("a", "读过了。正在")]).reader;
    expect(readAll([[reply("a", "读过了。正在写这句。")]], start).spoken).toEqual(["正在写这句。"]);
  });

  it("reads only the newest of replies that arrive complete together", () => {
    const { spoken } = readAll([
      [
        other("question"),
        reply("a", "甲。", false),
        reply("b", "乙。", false),
        reply("c", "丙。", false),
      ],
    ]);
    expect(spoken).toEqual(["丙。"]);
  });

  it("waits for the thread's first rows before choosing what is new", () => {
    const empty = advanceReplyReader(NEW_REPLY_READER, []);
    expect(empty.reader.known).toBeNull();
    const loaded = advanceReplyReader(empty.reader, [reply("h", "历史。", false)]);
    expect(loaded.sentences).toEqual([]);
  });
});

describe("stop holds", () => {
  it("keeps the rest of a stopped reply silent and reads the next reply", () => {
    const first = readAll([[reply("a", "一。二")]]);
    expect(first.spoken).toEqual(["一。"]);
    const after = readAll(
      [
        [reply("a", "一。二。三。")],
        [reply("a", "一。二。三。四。", false)],
        [reply("a", "一。二。三。四。", false), reply("b", "下一条。")],
      ],
      muteReplyReader(first.reader),
    );
    expect(after.spoken).toEqual(["下一条。"]);
  });
});
