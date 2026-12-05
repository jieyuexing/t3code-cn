import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import {
  activeAdvisorIndices,
  advisorSelection,
  advisorSelectionKey,
  composerChoicesVisible,
  EMPTY_ADVISOR_SELECTION,
  isAdvisorItemChoice,
  mergeComposerChoices,
  type AdvisorSelection,
} from "@t3tools/client-runtime/composer-choices-cn";
import { EnvironmentId, type OrchestrationV2Run, RunId } from "@t3tools/contracts";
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
