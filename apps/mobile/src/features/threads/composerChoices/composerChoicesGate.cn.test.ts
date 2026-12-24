import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import {
  activeAdvisorIndices,
  advisorSelection,
  advisorSelectionKey,
  composerChoicesVisible,
  EMPTY_ADVISOR_SELECTION,
  isAdvisorItemChoice,
  isOptionChoice,
  mergeComposerChoices,
  optionSelection,
  optionSelectionKey,
  toggledAdvisorIndices,
  type AdvisorSelection,
} from "@t3tools/client-runtime/composer-choices-cn";
import { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  composerChoicesRunId,
  dismissComposerChoices,
  isComposerChoicesDismissed,
  offeredSuggestionText,
  readComposerChoiceDismissals,
  retainedAdvisorSelection,
} from "./composerChoicesGate.cn";

const runId = RunId.make("run-1");
const summary = (status: ThreadRunSummary["status"], startedAt: string | null = "t") =>
  ({
    runId,
    status,
    requestedAt: null,
    startedAt,
    completedAt: null,
    assistantMessageId: null,
  }) satisfies ThreadRunSummary;

describe("手机端快捷条：哪一轮、哪条建议", () => {
  it("只有最新一轮完成后才出", () => {
    expect(composerChoicesRunId(summary("completed"), [])).toBe(runId);
    expect(composerChoicesRunId(summary("running"), [])).toBeNull();
    expect(composerChoicesRunId(null, [])).toBeNull();
  });

  it("插话把排队的 run 取消在开跑前时，回看上一轮已完成的 run", () => {
    const previous = { id: RunId.make("run-0"), status: "completed" } as OrchestrationV2Run;
    expect(composerChoicesRunId(summary("cancelled", null), [previous])).toBe(previous.id);
  });

  it("建议必须属于这一轮，否则当没有", () => {
    expect(offeredSuggestionText({ runId, text: "x" }, runId)).toBe("x");
    expect(offeredSuggestionText({ runId: RunId.make("run-0"), text: "x" }, runId)).toBeNull();
    expect(offeredSuggestionText(null, runId)).toBeNull();
    expect(offeredSuggestionText({ runId, text: "x" }, null)).toBeNull();
  });

  it("关闭按环境加轮次记，换轮或换环境不受影响", () => {
    const env = EnvironmentId.make("env-a");
    dismissComposerChoices(env, runId);
    const keys = readComposerChoiceDismissals();
    expect(isComposerChoicesDismissed(keys, env, runId)).toBe(true);
    expect(isComposerChoicesDismissed(keys, EnvironmentId.make("env-b"), runId)).toBe(false);
    expect(isComposerChoicesDismissed(keys, env, RunId.make("run-2"))).toBe(false);
  });
});

describe("手机端快捷条：手动改字后收起，退格不重开", () => {
  const advisors = mergeComposerChoices("做完了。", [
    { kind: "challenge", label: "先确认", fill: "先确认需求边界" },
    { kind: "next", label: "继续", fill: "继续实现下一步" },
  ]).filter(isAdvisorItemChoice);
  const key = advisorSelectionKey("env", "thread", runId, "payload");

  // One render of the strip: what shows for this draft, and the selection it keeps.
  const render = (selection: AdvisorSelection, prompt: string) => {
    const active = activeAdvisorIndices(selection, key, prompt, advisors.length);
    const visible = composerChoicesVisible(advisors.length + 1, prompt, active.length);
    return { visible, active, selection: retainedAdvisorSelection(selection, visible) };
  };

  it("改字后收起；退格回到生成文本也不重开；清空后重新出现且未选中", () => {
    const picked = advisorSelection(key, [0, 1], advisors);
    expect(render(picked, picked.generatedText)).toMatchObject({ visible: true, active: [0, 1] });

    const edited = render(picked, `${picked.generatedText}！`);
    expect(edited.visible).toBe(false);
    expect(edited.selection).toBe(EMPTY_ADVISOR_SELECTION);

    expect(render(edited.selection, picked.generatedText).visible).toBe(false);
    expect(render(edited.selection, "")).toMatchObject({ visible: true, active: [] });
  });

  it("正在显示时保留选择", () => {
    const picked = advisorSelection(key, [1], advisors);
    expect(render(picked, picked.generatedText).selection).toBe(picked);
  });
});

describe("手机端快捷条：回复选项多选", () => {
  const choices = mergeComposerChoices("**甲（推荐）**：快\n**乙**：稳", [
    { kind: "next", label: "继续", fill: "继续实现下一步" },
  ]);
  const options = choices.filter(isOptionChoice);
  const advisors = choices.filter(isAdvisorItemChoice);
  const advisorKey = advisorSelectionKey("env", "thread", runId, "payload");
  const optionKey = optionSelectionKey("env", "thread", runId);

  // One render of the strip, as in the component: both groups' picks count toward visibility.
  const render = (selection: AdvisorSelection, prompt: string) => {
    const active = activeAdvisorIndices(selection, advisorKey, prompt, advisors.length);
    const activeOptions = activeAdvisorIndices(selection, optionKey, prompt, options.length);
    const visible = composerChoicesVisible(
      choices.length,
      prompt,
      active.length + activeOptions.length,
    );
    return {
      visible,
      active,
      activeOptions,
      selection: retainedAdvisorSelection(selection, visible),
    };
  };

  it("点选项填「选 标号：原文」并保持显示；再点一个合成多行，再点取消", () => {
    const first = optionSelection(optionKey, toggledAdvisorIndices([], 1, options.length), options);
    expect(first.generatedText).toBe("选 乙：稳");
    expect(render(first, first.generatedText)).toMatchObject({ visible: true, activeOptions: [1] });

    const both = optionSelection(optionKey, toggledAdvisorIndices([1], 0, options.length), options);
    expect(both.generatedText).toBe("选 甲：（推荐）快\n选 乙：稳");
    expect(render(both, both.generatedText)).toMatchObject({ activeOptions: [0, 1] });

    const back = optionSelection(
      optionKey,
      toggledAdvisorIndices([0, 1], 0, options.length),
      options,
    );
    expect(back.generatedText).toBe("选 乙：稳");
  });

  it("顾问的建议晚到不影响已选的选项；改字后收起，清空后回到未选中", () => {
    const picked = optionSelection(optionKey, [0], options);
    const late = advisorSelectionKey("env", "thread", runId, "late payload");
    expect(late).not.toBe(advisorKey);
    expect(render(picked, picked.generatedText)).toMatchObject({
      visible: true,
      activeOptions: [0],
    });

    const edited = render(picked, `${picked.generatedText}！`);
    expect(edited.visible).toBe(false);
    expect(edited.selection).toBe(EMPTY_ADVISOR_SELECTION);
    expect(render(edited.selection, "")).toMatchObject({ visible: true, activeOptions: [] });
  });
});
