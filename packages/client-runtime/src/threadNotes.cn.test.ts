import { expect, it } from "vite-plus/test";

import { createThreadNoteStorage, previewLines } from "./threadNotes.cn.ts";

it("慢存储上只写正在写的和最新一份，失败的草稿重开仍在", async () => {
  const written: string[] = [];
  const first = Promise.withResolvers<void>();
  let failing = false;
  const notes = createThreadNoteStorage({
    read: async () => written.at(-1),
    write: async (_key, text) => {
      if (text === "1") await first.promise;
      if (failing) throw new Error("disk full");
      written.push(text);
    },
  });

  const started = notes.write("a", "1");
  await Promise.resolve();
  const rest = ["2", "3", "4"].map((text) => notes.write("a", text));
  const reopened = notes.read("a");
  first.resolve();
  await Promise.all([started, ...rest]);
  expect(written).toEqual(["1", "4"]);
  expect(await reopened).toEqual({ text: "4", status: "ready" });

  failing = true;
  expect(await notes.write("a", "5")).toEqual({ text: "5", status: "unsaved" });
  expect(await notes.read("a")).toEqual({ text: "5", status: "unsaved" });
  failing = false;
  expect(await notes.write("a", "6")).toEqual({ text: "6", status: "ready" });
  expect(written).toEqual(["1", "4", "6"]);
});

it("代码块里的待办示例不可勾选，嵌套待办保留层级", () => {
  const text = [
    "- [ ] 父",
    "  - [ ] 子",
    "```md",
    "- [ ] 示例 **原文**",
    "~~~",
    "```",
    "- [x] 之后",
    "```行内``` 不是代码块",
    "- [ ] 末尾",
  ].join("\n");
  const rows = previewLines(text);
  expect(rows.map(({ item }) => item.kind)).toEqual([
    "task",
    "task",
    "text",
    "text",
    "text",
    "text",
    "task",
    "text",
    "task",
  ]);
  expect(rows.slice(0, 2).map(({ indent }) => indent)).toEqual([0, 2]);
  expect(rows[3]!.parts.map((part) => part.text)).toEqual(["- [ ] 示例 **原文**"]);
});
