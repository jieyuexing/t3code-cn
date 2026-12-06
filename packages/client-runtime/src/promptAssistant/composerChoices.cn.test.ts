import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  activeAdvisorIndices,
  advisorSelection,
  advisorSelectionKey,
  composerChoices,
  composerChoicesVisible,
  EMPTY_ADVISOR_SELECTION,
  formatAdvisorSelection,
  isAdvisorItemChoice,
  isAdvisorMergeChoice,
  isSocraticAdvisor,
  mergeComposerChoices,
  toggledAdvisorIndices,
} from "./composerChoices.cn.ts";
import type { PromptAdvisorItem } from "./promptAdvisorPayload.cn.ts";

const fills = (reply: string) => composerChoices(reply).map((choice) => choice.fill);

describe("输入框决策快捷条的按钮", () => {
  it("两个以上选项：「按推荐」在最前，其后是选项，推荐项在前", () => {
    expect(fills("**甲**：慢\n**乙（推荐）**：快\n**丙**：折中")).toEqual([
      "按推荐",
      "乙",
      "甲",
      "丙",
    ]);
  });

  it("只有一个标号或没有选项：没有按钮", () => {
    expect(fills("**甲**：只有一项")).toEqual([]);
    expect(fills("做完了。")).toEqual([]);
  });

  it("多组选项，或只有「待你定」没有标号：只给「按推荐」", () => {
    expect(fills("**甲**：a\n**乙**：b\n\n**甲**：c\n**乙**：d")).toEqual(["按推荐"]);
    expect(fills("## 待你定\n1. 要不要合并？")).toEqual(["按推荐"]);
  });
});

const advisor = (
  kind: PromptAdvisorItem["kind"],
  label: string,
  fill: string,
): PromptAdvisorItem => ({
  kind,
  label,
  fill,
});
const LISTED = "**甲（推荐）**：快\n**乙**：稳";
const view = (reply: string, items: ReadonlyArray<PromptAdvisorItem>) =>
  mergeComposerChoices(reply, items).map((choice) => [
    choice.source ?? "rule",
    choice.badge,
    choice.fill,
  ]);

describe("规则按钮与上下文顾问的融合", () => {
  it("没有顾问建议时与规则按钮完全一致", () => {
    expect(mergeComposerChoices(LISTED, [])).toEqual(composerChoices(LISTED));
    expect(mergeComposerChoices("做完了。", [])).toEqual([]);
  });

  it("规则有按钮：顾问整组排在回复选项左侧，2 枚以上带前置合并按钮，1 枚时不带合并按钮", () => {
    const items = [
      advisor("next", "验收", "先跑回归"),
      advisor("angle", "第三条路", "有没有不拆分的做法？"),
      advisor("challenge", "漏了回滚", "两个方案都没说怎么回滚？"),
    ];
    expect(view(LISTED, items)).toEqual([
      [
        "advisor",
        "全部",
        "请逐条回应以下几点：\n1. 先跑回归\n2. 有没有不拆分的做法？\n3. 两个方案都没说怎么回滚？",
      ],
      ["advisor", "推进", "先跑回归"],
      ["advisor", "换角度", "有没有不拆分的做法？"],
      ["advisor", "反问", "两个方案都没说怎么回滚？"],
      ["rule", undefined, "按推荐"],
      ["rule", undefined, "甲"],
      ["rule", undefined, "乙"],
    ]);
    expect(view(LISTED, [advisor("next", "验收", "先跑回归")])).toEqual([
      ["advisor", "推进", "先跑回归"],
      ["rule", undefined, "按推荐"],
      ["rule", undefined, "甲"],
      ["rule", undefined, "乙"],
    ]);
  });

  it("只有「按推荐」时，顾问整组同样排在「按推荐」左侧", () => {
    expect(view("## 待你定\n1. 合并吗？", [advisor("challenge", "盲点", "CI 绿了吗？")])).toEqual([
      ["advisor", "反问", "CI 绿了吗？"],
      ["rule", undefined, "按推荐"],
    ]);
    expect(
      view("## 待你定\n1. 合并吗？", [
        advisor("challenge", "盲点", "CI 绿了吗？"),
        advisor("angle", "收窄", "能不能拆成两步？"),
      ]),
    ).toEqual([
      ["advisor", "全部", "请逐条回应以下几点：\n1. CI 绿了吗？\n2. 能不能拆成两步？"],
      ["advisor", "反问", "CI 绿了吗？"],
      ["advisor", "换角度", "能不能拆成两步？"],
      ["rule", undefined, "按推荐"],
    ]);
  });

  it("规则为空：顾问的 1–3 枚全部展示，徽标按 kind，英文 fill 用英文徽标；2 枚以上最前面放合并按钮", () => {
    expect(
      view("改完了，测试通过。", [
        advisor("challenge", "盲点", "回归测试覆盖了吗？"),
        advisor("next", "验收", "跑一遍完整测试"),
        advisor("angle", "收窄", "只改登录页会怎样？"),
      ]),
    ).toEqual([
      [
        "advisor",
        "全部",
        "请逐条回应以下几点：\n1. 回归测试覆盖了吗？\n2. 跑一遍完整测试\n3. 只改登录页会怎样？",
      ],
      ["advisor", "反问", "回归测试覆盖了吗？"],
      ["advisor", "推进", "跑一遍完整测试"],
      ["advisor", "换角度", "只改登录页会怎样？"],
    ]);
    expect(
      view("Done.", [
        advisor("challenge", "Gap", "Did the regression suite cover this?"),
        advisor("next", "Verify", "Run the full suite"),
        advisor("angle", "Narrow", "What if only the login page changes?"),
      ]).map(([, badge]) => badge),
    ).toEqual(["All", "Challenge", "Next", "Angle"]);
    expect(view(LISTED, [advisor("challenge", "Gap", "Did you check rollback?")]).at(0)?.[1]).toBe(
      "Challenge",
    );
  });

  it("合并按钮：0 或 1 枚顾问不出，2 或 3 枚顾问时放在最前面（有或没有回复选项均一致），按建议语言输出中英文并正确拼装", () => {
    expect(mergeComposerChoices("改完了。", [])).toEqual([]);
    expect(mergeComposerChoices("改完了。", [advisor("next", "验收", "跑测试")])).toHaveLength(1);

    const two = mergeComposerChoices("改完了。", [
      advisor("challenge", "盲点", "回归覆盖了吗？"),
      advisor("next", "验收", "跑一遍完整测试"),
    ]);
    expect(two).toHaveLength(3);
    expect(two[0]).toEqual({
      source: "advisor",
      badge: "全部",
      label: "合并 2 条",
      fill: "请逐条回应以下几点：\n1. 回归覆盖了吗？\n2. 跑一遍完整测试",
      detail: "",
    });

    const three = mergeComposerChoices("改完了。", [
      advisor("challenge", "盲点", "问题一"),
      advisor("next", "验收", "问题二"),
      advisor("angle", "收窄", "问题三"),
    ]);
    expect(three).toHaveLength(4);
    expect(three[0]).toEqual({
      source: "advisor",
      badge: "全部",
      label: "合并 3 条",
      fill: "请逐条回应以下几点：\n1. 问题一\n2. 问题二\n3. 问题三",
      detail: "",
    });

    const threeEn = mergeComposerChoices("Done.", [
      advisor("challenge", "Gap", "Did the regression suite cover this?"),
      advisor("next", "Verify", "Run the full suite"),
      advisor("angle", "Narrow", "What if only the login page changes?"),
    ]);
    expect(threeEn).toHaveLength(4);
    expect(threeEn[0]).toEqual({
      source: "advisor",
      badge: "All",
      label: "Merge 3",
      fill: [
        "Please respond to each point:",
        "1. Did the regression suite cover this?",
        "2. Run the full suite",
        "3. What if only the login page changes?",
      ].join("\n"),
      detail: "",
    });

    const mixed = mergeComposerChoices("Done.", [
      advisor("challenge", "Gap", "Did the regression suite cover this?"),
      advisor("next", "验收", "跑一遍完整测试"),
    ]);
    expect(mixed[0]).toEqual({
      source: "advisor",
      badge: "全部",
      label: "合并 2 条",
      fill: "请逐条回应以下几点：\n1. Did the regression suite cover this?\n2. 跑一遍完整测试",
      detail: "",
    });

    const withOptions = mergeComposerChoices(LISTED, [
      advisor("challenge", "盲点", "漏了回滚？"),
      advisor("angle", "收窄", "能不能先灰度？"),
    ]);
    expect(withOptions).toHaveLength(6);
    expect(withOptions[0]).toEqual({
      source: "advisor",
      badge: "全部",
      label: "合并 2 条",
      fill: "请逐条回应以下几点：\n1. 漏了回滚？\n2. 能不能先灰度？",
      detail: "",
    });
    expect(withOptions.slice(3).map((choice) => choice.fill)).toEqual(["按推荐", "甲", "乙"]);

    const withPendingOnly = mergeComposerChoices("## 待你定\n1. 要不要合并？", [
      advisor("challenge", "盲点", "CI 绿了吗？"),
      advisor("angle", "收窄", "能不能拆成两步？"),
    ]);
    expect(withPendingOnly).toHaveLength(4);
    expect(withPendingOnly[0]?.label).toBe("合并 2 条");
    expect(withPendingOnly.at(-1)?.fill).toBe("按推荐");
  });

  it("顾问按钮保留 kind、label 与完整 fill", () => {
    expect(mergeComposerChoices("Done.", [advisor("next", "Verify", "Run it")])).toEqual([
      {
        source: "advisor",
        kind: "next",
        badge: "Next",
        label: "Verify",
        fill: "Run it",
        detail: "",
      },
    ]);
  });

  it("多选格式化：0 条清空，1 条返回原文，2 条及以上按入参顺序生成中英文编号列表，并可区分建议按钮与合并按钮", () => {
    expect(formatAdvisorSelection([])).toBe("");
    expect(formatAdvisorSelection([advisor("challenge", "盲点", "回归覆盖了吗？")])).toBe(
      "回归覆盖了吗？",
    );
    expect(
      formatAdvisorSelection([
        advisor("challenge", "盲点", "回归覆盖了吗？"),
        advisor("angle", "收窄", "能不能先灰度？"),
      ]),
    ).toBe("请逐条回应以下几点：\n1. 回归覆盖了吗？\n2. 能不能先灰度？");
    expect(
      formatAdvisorSelection([
        advisor("challenge", "Gap", "Check min > max?"),
        advisor("angle", "Narrow", "Reuse clamp in metrics?"),
      ]),
    ).toBe("Please respond to each point:\n1. Check min > max?\n2. Reuse clamp in metrics?");
    expect(
      formatAdvisorSelection([
        advisor("challenge", "Gap", "Check min > max?"),
        advisor("next", "验收", "跑一遍完整测试"),
      ]),
    ).toBe("请逐条回应以下几点：\n1. Check min > max?\n2. 跑一遍完整测试");

    const merged = mergeComposerChoices("改完了。", [
      advisor("challenge", "盲点", "问题一"),
      advisor("next", "验收", "问题二"),
    ]);
    expect(merged.map((choice) => isAdvisorItemChoice(choice))).toEqual([false, true, true]);
    expect(merged.map((choice) => isAdvisorMergeChoice(choice))).toEqual([true, false, false]);

    const mergedWithRules = mergeComposerChoices(LISTED, [
      advisor("challenge", "盲点", "问题一"),
      advisor("next", "验收", "问题二"),
    ]);
    expect(mergedWithRules.map((choice) => isAdvisorItemChoice(choice))).toEqual([
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
    expect(mergedWithRules.map((choice) => isAdvisorMergeChoice(choice))).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("顾问多选状态（网页与手机端共用）", () => {
  const items: PromptAdvisorItem[] = [
    { kind: "challenge", label: "先确认", fill: "先确认需求边界" },
    { kind: "next", label: "继续", fill: "继续实现下一步" },
    { kind: "angle", label: "换个看法", fill: "从用户角度看" },
  ];
  const advisors = mergeComposerChoices("做完了。", items).filter(isAdvisorItemChoice);
  const key = advisorSelectionKey("env", "thread", RunId.make("run-1"), "payload");

  it("多选按显示顺序拼装，输入框文字等于生成文本时保持选中", () => {
    const picked = advisorSelection(key, toggledAdvisorIndices([], 2, 3), advisors);
    const both = advisorSelection(
      key,
      toggledAdvisorIndices(activeAdvisorIndices(picked, key, picked.generatedText, 3), 0, 3),
      advisors,
    );
    expect(both.indices).toEqual([0, 2]);
    expect(both.generatedText).toBe("请逐条回应以下几点：\n1. 先确认需求边界\n2. 从用户角度看");
    expect(activeAdvisorIndices(both, key, both.generatedText, 3)).toEqual([0, 2]);
    expect(composerChoicesVisible(4, both.generatedText, 2)).toBe(true);
  });

  it("用户改了文字：选择失效、快捷条收起；清空后重新出现且回到未选中", () => {
    const picked = advisorSelection(key, [1], advisors);
    const edited = `${picked.generatedText}，顺便补测试`;
    expect(activeAdvisorIndices(picked, key, edited, 3)).toEqual([]);
    expect(composerChoicesVisible(4, edited, 0)).toBe(false);
    expect(activeAdvisorIndices(picked, key, "", 3)).toEqual([]);
    expect(composerChoicesVisible(4, "", 0)).toBe(true);
  });

  it("换轮或换建议：旧选择不再生效", () => {
    const picked = advisorSelection(key, [0], advisors);
    const nextRun = advisorSelectionKey("env", "thread", RunId.make("run-2"), "payload");
    expect(activeAdvisorIndices(picked, nextRun, picked.generatedText, 3)).toEqual([]);
    expect(advisorSelectionKey("env", "thread", null, "payload")).toBe("");
    expect(activeAdvisorIndices(EMPTY_ADVISOR_SELECTION, "", "", 3)).toEqual([]);
  });

  it("「全部」未全选时全选、已全选时全部取消；单枚再点取消", () => {
    expect(toggledAdvisorIndices([1], "all", 3)).toEqual([0, 1, 2]);
    expect(toggledAdvisorIndices([0, 1, 2], "all", 3)).toEqual([]);
    expect(toggledAdvisorIndices([0, 2], 2, 3)).toEqual([0]);
    expect(advisorSelection(key, [], advisors).generatedText).toBe("");
    expect(advisorSelection(key, [5], advisors).indices).toEqual([]);
  });

  it("没有按钮时不显示", () => {
    expect(composerChoicesVisible(0, "", 0)).toBe(false);
  });
});

describe("苏格拉底反问模式（去嘴替，网页与手机端共用）", () => {
  const questions: PromptAdvisorItem[] = [
    { kind: "challenge", label: "回滚路径", fill: "这次改动出问题时你打算怎么回滚？" },
    { kind: "next", label: "验收标准", fill: "你怎么判断这件事算做完了？" },
    { kind: "angle", label: "缩小范围", fill: "只改登录页够不够？" },
  ];
  const choices = mergeComposerChoices("**甲（推荐）**：快\n**乙**：稳", questions, "socratic");
  const advisors = choices.filter(isAdvisorItemChoice);
  const key = advisorSelectionKey("env", "thread", RunId.make("run-s"), "payload");

  it("坏样本②：2 枚以上反问也没有「全部 / 合并 N 条」按钮，徽标统一为「思考」", () => {
    expect(choices.some(isAdvisorMergeChoice)).toBe(false);
    expect(advisors.map((choice) => [choice.badge, choice.label, choice.style])).toEqual([
      ["思考", "回滚路径", "socratic"],
      ["思考", "验收标准", "socratic"],
      ["思考", "缩小范围", "socratic"],
    ]);
    expect(choices.slice(3).map((choice) => choice.fill)).toEqual(["按推荐", "甲", "乙"]);
    expect(
      mergeComposerChoices(
        "做完了。",
        [
          { kind: "challenge", label: "Rollback", fill: "How would you roll back?" },
          { kind: "next", label: "Done?", fill: "What tells you it is done?" },
        ],
        "socratic",
      ).map((choice) => choice.badge),
    ).toEqual(["Think", "Think"]);
  });

  it("坏样本②：即使拿到多条，拼装也绝不出「请逐条回应以下几点」或编号列表", () => {
    const text = formatAdvisorSelection(advisors);
    expect(text).not.toMatch(/请逐条回应以下几点|Please respond to each point|^\d+\. /m);
    expect(text).toBe("顾问反问：这次改动出问题时你打算怎么回滚？\n我的回答：");
    const picked = advisorSelection(key, [0, 2], advisors);
    expect(picked.indices).toEqual([0]);
    expect(picked.generatedText).toBe(text);
  });

  it("单选思考锚点：点另一枚换成那一枚，再点取消清空，「全部」无效", () => {
    expect(toggledAdvisorIndices([], 1, 3, true)).toEqual([1]);
    expect(toggledAdvisorIndices([1], 2, 3, true)).toEqual([2]);
    expect(toggledAdvisorIndices([2], 2, 3, true)).toEqual([]);
    expect(toggledAdvisorIndices([2], "all", 3, true)).toEqual([2]);
    const picked = advisorSelection(key, toggledAdvisorIndices([], 1, 3, true), advisors);
    expect(picked.generatedText).toBe("顾问反问：你怎么判断这件事算做完了？\n我的回答：");
    expect(activeAdvisorIndices(picked, key, picked.generatedText, 3)).toEqual([1]);
    expect(composerChoicesVisible(choices.length, picked.generatedText, 1)).toBe(true);
    expect(isSocraticAdvisor(advisors)).toBe(true);
  });

  it("英文反问用英文锚点", () => {
    const english = mergeComposerChoices(
      "Done.",
      [{ kind: "challenge", label: "Rollback", fill: "How would you roll back?" }],
      "socratic",
    ).filter(isAdvisorItemChoice);
    expect(formatAdvisorSelection(english)).toBe(
      "Advisor question: How would you roll back?\nMy answer:",
    );
  });

  it("direct（含不带 style 的旧编码串）行为零回归：照旧有合并按钮与编号拼装", () => {
    const direct = mergeComposerChoices("做完了。", questions, "direct");
    expect(direct).toEqual(mergeComposerChoices("做完了。", questions));
    expect(direct.some(isAdvisorMergeChoice)).toBe(true);
    expect(direct.some((choice) => choice.style !== undefined)).toBe(false);
    expect(isSocraticAdvisor(direct.filter(isAdvisorItemChoice))).toBe(false);
    expect(toggledAdvisorIndices([1], 2, 3)).toEqual([1, 2]);
    expect(formatAdvisorSelection(direct.filter(isAdvisorItemChoice))).toMatch(
      /^请逐条回应以下几点：\n1\. /,
    );
  });
});
