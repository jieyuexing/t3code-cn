import { describe, expect, it } from "vite-plus/test";
import { replyOptions } from "./replyOptions.cn.ts";

const labels = (reply: string) => {
  const options = replyOptions(reply);
  return options === "multi" ? options : options.map((option) => option.label);
};

describe("提取带标号的选项", () => {
  it("正样本一：粗体标号，说明接在后面", () => {
    const reply = [
      "两条路：",
      "",
      "**甲（推荐）：只改现有的派发检查**",
      "**乙：再在实际执行处拦一道**",
      "**丙：不改检查**",
    ].join("\n");
    expect(replyOptions(reply)).toEqual([
      { label: "甲", recommended: true, text: "（推荐）只改现有的派发检查" },
      { label: "乙", recommended: false, text: "再在实际执行处拦一道" },
      { label: "丙", recommended: false, text: "不改检查" },
    ]);
  });

  it("正样本二：序号加标号，可带“选项”“方案”前缀与全角分隔", () => {
    expect(labels("1. 方案A：保留\n2. 方案B：删除")).toEqual(["A", "B"]);
    expect(labels("- 选项 甲、保留\n- 选项 乙、删除")).toEqual(["甲", "乙"]);
    expect(labels("1. 甲（先做）\n2. 乙（后做）")).toEqual(["甲", "乙"]);
  });

  it("反样本一：标号后紧跟别的字，不是选项", () => {
    expect(replyOptions("1. 甲方已确认\n2. 乙方待定\n3. Apple 已发布")).toEqual([]);
  });

  it("反样本二：没有列表符也不是粗体的行，只有一项也不算", () => {
    expect(replyOptions("甲：保留\n乙：删除")).toEqual([]);
    expect(replyOptions("**甲**：只有这一项")).toEqual([]);
    expect(replyOptions("")).toEqual([]);
  });

  it("同一标号出现两次以上是多组，标号不再可信", () => {
    expect(labels("**甲**：先说 X\n**乙**：再说 X\n\n另一件事：\n**甲**：保留\n**乙**：删除")).toBe(
      "multi",
    );
  });

  it("只有一个标号重复时没有选项", () => {
    expect(replyOptions("**甲**：a\n**甲**：b")).toEqual([]);
  });

  it("推荐项排第一，其余保持原顺序；“不推荐”不算推荐", () => {
    const options = replyOptions("- **甲**：不推荐\n- **乙**：慢\n- **丙（推荐）**：快");
    expect(options).toMatchObject([
      { label: "丙", recommended: true },
      { label: "甲", recommended: false },
      { label: "乙", recommended: false },
    ]);
  });

  it("最多四项，推荐项在第五位时仍排进来", () => {
    expect(labels("- 甲. 一\n- 乙. 二\n- 丙. 三\n- 丁. 四\n- A. 五（推荐）")).toEqual([
      "A",
      "甲",
      "乙",
      "丙",
    ]);
  });

  it("标题写成“3. 待你定：…”时，标题不算选项，标号照常取", () => {
    const reply = "做完了。\n\n3. 待你定：\n   - 甲：合并\n   - 乙：不合并\n";
    expect(labels(reply)).toEqual(["甲", "乙"]);
  });

  it("去掉说明里的 Markdown 标记", () => {
    expect(
      replyOptions("- **乙**：改 `main` 与 [说明](http://x.test)\n- **丙**：不改"),
    ).toMatchObject([{ label: "乙", text: "改 main 与 说明" }, { label: "丙" }]);
  });

  it("正样本三：Markdown 表格首列带标号、加粗、前缀与括注", () => {
    const reply = [
      "## 三个方案（你选一个）",
      "| 方案 | 做法 | 风险 |",
      "|---|---|---|",
      "| **A（推荐）** | 搬迁并留指针 | 低 |",
      "| B | 原地拆分 | 中 |",
    ].join("\n");
    expect(replyOptions(reply)).toEqual([
      { label: "A", recommended: true, text: "（推荐）搬迁并留指针" },
      { label: "B", recommended: false, text: "原地拆分" },
    ]);
    expect(
      labels("| 选项 | 说明 |\n|---|---|\n| **方案甲**（先做） | 保留 |\n| 选项乙(后做) | 删除 |"),
    ).toEqual(["甲", "乙"]);
    expect(replyOptions("| **A** | 不推荐 |\n| **B（推荐）** | 更稳 |")).toMatchObject([
      { label: "B", recommended: true },
      { label: "A", recommended: false },
    ]);
  });

  it("反样本三：普通数据表、文件名表、单个标号表格与多组重复表格", () => {
    expect(replyOptions("| 文件 | 说明 |\n|---|---|\n| A.ts | 入口 |\n| B.ts | 实现 |")).toEqual(
      [],
    );
    expect(replyOptions("| 编号 | 名称 |\n|---|---|\n| 1 | 第一项 |\n| 2 | 第二项 |")).toEqual([]);
    expect(replyOptions("| 方案 | 做法 |\n|---|---|\n| **A（推荐）** | 只有一行 |")).toEqual([]);
    expect(replyOptions("| A | 一 |\n| A（补充） | 二 |")).toEqual([]);
    expect(replyOptions("| A |\n| B |")).toEqual([]);
    expect(labels("| A | 一 |\n| B | 二 |\n\n另一组：\n| A | 三 |\n| B | 四 |")).toBe("multi");
  });
});
