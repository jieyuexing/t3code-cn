import { createMemoryHistory } from "@tanstack/react-router";
import { RunId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  assistantItem,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../../test/fakeEnvironment";
import { render } from "../../../../test/render";
import { PROMPT_ADVISOR_PREFIX } from "@t3tools/client-runtime/composer-choices-cn";
import { useAdvisorSwitchStore } from "../settings/advisorSwitch.cn";

// The socket is the only fake layer, so a send lands in `dispatchedCommands` and goes nowhere else.
vi.mock(
  "../../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const LISTED = "两条路：\n\n- **甲（推荐）**：只改检查\n- **乙**：再拦一道\n";
const ONLY_PENDING = "做完了。\n\n## 待你定\n1. 要不要合并？\n";

const advisorPayload = (...items: ReadonlyArray<readonly [string, string, string]>) =>
  `${PROMPT_ADVISOR_PREFIX}${JSON.stringify({
    items: items.map(([kind, label, fill]) => ({ kind, label, fill })),
  })}`;

/** The thread's only reply, ending in `reply`, opened with the next-step suggestions on. */
async function openThread(
  name: string,
  reply: string,
  suggestion?: string,
  options?: { readonly expectStrip?: boolean; readonly promptSuggestionsEnabled?: boolean },
) {
  const history = threadWithHistory(name, 1);
  const runId = RunId.make(`${name}-run-0`);
  const thread = {
    ...history,
    items: history.items.map((item) =>
      item.type === "assistant_message"
        ? assistantItem(history.id, runId, item.id, item.ordinal, reply)
        : item,
    ),
  };
  const environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    settings: { promptSuggestionsEnabled: options?.promptSuggestionsEnabled ?? true },
    ...(suggestion === undefined ? {} : { promptSuggestion: { runId, text: suggestion } }),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const strip = page.getByRole("group", { name: "Reply options" });
  if (options?.expectStrip !== false) await expect.element(strip).toBeVisible();
  return {
    strip,
    editor: page.getByTestId("composer-editor"),
    sent: () => dispatchedCommands().filter((command) => command.type === "message.dispatch"),
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

it("点「按推荐」直接发出这三个字，输入框保持为空", async () => {
  await using view = await openThread("choices-follow", LISTED);
  await view.strip.getByRole("button", { name: "按推荐", exact: true }).click();
  await vi.waitFor(() => expect(view.sent()).toHaveLength(1));
  expect(JSON.stringify(view.sent()[0])).toContain("按推荐");
  expect(view.editor.element().textContent).toBe("");
});

it("点选项填入「选 标号：原文」，不发送", async () => {
  await using view = await openThread("choices-label", LISTED);
  await view.strip.getByRole("button", { name: /^乙/ }).click();
  await expect.element(view.editor).toHaveTextContent("选 乙：再拦一道");
  expect(view.sent()).toHaveLength(0);
});

it("选项可多选与取消：多个合成一条按显示顺序逐行填入，取消回到单条，再取消清空且快捷条保持", async () => {
  await using view = await openThread("choices-option-toggle", LISTED);
  const first = view.strip.getByRole("button", { name: /^甲/ });
  const second = view.strip.getByRole("button", { name: /^乙/ });
  const lines = () => [...view.editor.element().querySelectorAll("p")].map((p) => p.textContent);

  await expect.element(first).toHaveAttribute("aria-pressed", "false");
  await second.click();
  await expect.element(second).toHaveAttribute("aria-pressed", "true");
  await first.click();
  await expect.element(first).toHaveAttribute("aria-pressed", "true");
  await expect.element(second).toHaveAttribute("aria-pressed", "true");
  await expect.element(view.strip).toBeVisible();
  expect(lines()).toEqual(["选 甲：（推荐）只改检查", "选 乙：再拦一道"]);

  await first.click();
  await expect.element(first).toHaveAttribute("aria-pressed", "false");
  await expect.element(view.editor).toHaveTextContent("选 乙：再拦一道");
  expect(view.editor.element().textContent).not.toContain("甲");

  await second.click();
  await expect.element(second).toHaveAttribute("aria-pressed", "false");
  await expect.element(view.strip).toBeVisible();
  expect(view.editor.element().textContent).toBe("");
  expect(view.sent()).toHaveLength(0);
});

it("选中选项后手动改字则快捷条收起，清空后回到未选中", async () => {
  await using view = await openThread("choices-option-edit", LISTED);
  const second = view.strip.getByRole("button", { name: /^乙/ });
  await second.click();
  await userEvent.click(view.editor);
  await userEvent.keyboard("补充");
  await expect.element(view.strip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await expect.element(view.strip).toBeVisible();
  await expect.element(second).toHaveAttribute("aria-pressed", "false");
});

it("Tab 只填入第一个按钮，第一个是「按推荐」时也不发送", async () => {
  await using view = await openThread("choices-tab", ONLY_PENDING);
  await expect.element(view.strip.getByRole("button")).toHaveLength(1);
  await userEvent.click(view.editor);
  await userEvent.keyboard("{Tab}");
  await expect.element(view.editor).toHaveTextContent("按推荐");
  expect(view.sent()).toHaveLength(0);
});

it("Prompt suggestions 关着、顾问开关开着时，顾问建议照样进快捷条", async () => {
  useAdvisorSwitchStore.setState({ byEnvironment: { [ENVIRONMENT_ID]: true } });
  using _reset = {
    [Symbol.dispose]: () => useAdvisorSwitchStore.setState({ byEnvironment: {} }),
  };
  await using view = await openThread(
    "choices-advisor-own-switch",
    "改完了，测试通过。",
    advisorPayload(["next", "跑完整测试", "跑一遍完整测试并贴结果"]),
    { promptSuggestionsEnabled: false },
  );
  await expect.element(view.strip.getByRole("button", { name: /跑完整测试/ })).toBeVisible();
});

it("普通回复：顾问的建议显示成虚线按钮，点了只填入不发送，编码串不出现在输入框里", async () => {
  await using view = await openThread(
    "choices-advisor-plain",
    "改完了，测试通过。",
    advisorPayload(
      ["challenge", "回归没验证", "你确认过回归测试覆盖了这次改动吗？"],
      ["next", "跑完整测试", "跑一遍完整测试并贴结果"],
    ),
  );
  await expect.element(view.strip.getByRole("button", { name: /反问/ })).toBeVisible();
  await expect.element(view.strip.getByRole("button", { name: /推进/ })).toBeVisible();
  await view.strip.getByRole("button", { name: /回归没验证/ }).click();
  await expect.element(view.editor).toHaveTextContent("你确认过回归测试覆盖了这次改动吗？");
  expect(view.sent()).toHaveLength(0);
  expect(document.body.textContent).not.toContain("t3cn-advisor");
});

it("有规则按钮时顾问整组（含前置合并按钮）排在左侧，「按推荐」照旧直接发送", async () => {
  await using view = await openThread(
    "choices-advisor-listed",
    LISTED,
    advisorPayload(
      ["next", "验收", "先跑回归"],
      ["challenge", "漏了回滚", "两个方案都没说怎么回滚？"],
    ),
  );
  const buttons = [...view.strip.element().querySelectorAll("button")].map(
    (button) => button.textContent?.trim() ?? "",
  );
  expect(buttons).toHaveLength(6);
  expect(buttons[0]).toMatch(/全部.*合并 2 条/);
  expect(buttons[1]).toMatch(/推进.*验收/);
  expect(buttons[2]).toMatch(/反问.*漏了回滚/);
  expect(buttons[3]).toBe("按推荐");
  expect(buttons[4]).toMatch(/^甲/);
  expect(buttons[5]).toMatch(/^乙/);

  await view.strip.getByRole("button", { name: "按推荐", exact: true }).click();
  await vi.waitFor(() => expect(view.sent()).toHaveLength(1));
  expect(JSON.stringify(view.sent()[0])).toContain("按推荐");
});

it("顾问按钮的内容恰好是「按推荐」也只填入，不发送", async () => {
  await using view = await openThread(
    "choices-advisor-follow",
    "改完了。",
    advisorPayload(["next", "照做", "按推荐"]),
  );
  await view.strip.getByRole("button", { name: /照做/ }).click();
  await expect.element(view.editor).toHaveTextContent("按推荐");
  expect(view.sent()).toHaveLength(0);
});

it("Tab 填入第一枚顾问按钮，不发送", async () => {
  await using view = await openThread(
    "choices-advisor-tab",
    "改完了。",
    advisorPayload(["angle", "收窄", "只改登录页会怎样？"]),
  );
  await userEvent.click(view.editor);
  await userEvent.keyboard("{Tab}");
  await expect.element(view.editor).toHaveTextContent("只改登录页会怎样？");
  expect(view.sent()).toHaveLength(0);
});

it("Esc 收起快捷条后顾问按钮不再回来，编码串也不进占位符", async () => {
  await using view = await openThread(
    "choices-advisor-esc",
    "改完了。",
    advisorPayload(["challenge", "回归没验证", "你确认过回归测试覆盖了这次改动吗？"]),
  );
  await userEvent.click(view.editor);
  await userEvent.keyboard("{Escape}");
  await expect.element(view.strip).not.toBeInTheDocument();
  expect(
    page.getByTestId("composer-editor").element().getAttribute("aria-placeholder"),
  ).not.toContain("t3cn-advisor");
});

it("编码串损坏且回复没有选项时：没有快捷条，也不把原始串当灰字", async () => {
  await using _view = await openThread(
    "choices-advisor-damaged",
    "改完了。",
    `${PROMPT_ADVISOR_PREFIX}{not json`,
    { expectStrip: false },
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(page.getByRole("group", { name: "Reply options" })).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain("t3cn-advisor");
  expect(
    page.getByTestId("composer-editor").element().getAttribute("aria-placeholder"),
  ).not.toContain("t3cn-advisor");
});

it("普通上游灰字照旧显示，不被当成顾问串", async () => {
  await using _view = await openThread("choices-ghost", "改完了。", "跑一下测试", {
    expectStrip: false,
  });
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveAttribute("aria-placeholder", "跑一下测试");
});

it("普通回复有 2 枚以上顾问建议时显示合并按钮，点后填入编号汇总文本且不发送", async () => {
  await using view = await openThread(
    "choices-advisor-merge",
    "改完了，测试通过。",
    advisorPayload(
      ["challenge", "回归没验证", "你确认过回归测试覆盖了这次改动吗？"],
      ["next", "跑完整测试", "跑一遍完整测试并贴结果"],
    ),
  );
  const mergeButton = view.strip.getByRole("button", { name: /全部\s*合并 2 条/ });
  await expect.element(mergeButton).toBeVisible();
  await mergeButton.click();
  await expect
    .element(view.editor)
    .toHaveTextContent(
      "请逐条回应以下几点：你确认过回归测试覆盖了这次改动吗？跑一遍完整测试并贴结果",
    );
  const paragraphs = [...view.editor.element().querySelectorAll("p")].map((p) => p.textContent);
  expect(paragraphs[0]).toBe("请逐条回应以下几点：");
  const items = [...view.editor.element().querySelectorAll("ol li")].map((li) => li.textContent);
  expect(items).toEqual(["你确认过回归测试覆盖了这次改动吗？", "跑一遍完整测试并贴结果"]);
  expect(view.sent()).toHaveLength(0);
});

it("英文顾问建议的合并按钮显示英文标签，点后填入英文编号列表且不发送", async () => {
  await using view = await openThread(
    "choices-advisor-merge-en",
    "Done.",
    advisorPayload(
      ["challenge", "Check min > max", "Should clamp(x, min, max) assert when min > max or NaN?"],
      ["next", "Add math tests", "Add unit tests for negative and zero-length bounds."],
      ["angle", "Reuse in metrics", "Check whether metrics.ts can reuse clamp."],
    ),
  );
  const mergeButton = view.strip.getByRole("button", { name: /All\s*Merge 3/ });
  await expect.element(mergeButton).toBeVisible();
  await mergeButton.click();
  const paragraphs = [...view.editor.element().querySelectorAll("p")].map((p) => p.textContent);
  expect(paragraphs[0]).toBe("Please respond to each point:");
  const items = [...view.editor.element().querySelectorAll("ol li")].map((li) => li.textContent);
  expect(items).toEqual([
    "Should clamp(x, min, max) assert when min > max or NaN?",
    "Add unit tests for negative and zero-length bounds.",
    "Check whether metrics.ts can reuse clamp.",
  ]);
  expect(view.sent()).toHaveLength(0);
});

it("顾问按钮可多选与取消：选两条按按钮顺序编号，取消回到单条原文，再取消清空输入框", async () => {
  await using view = await openThread(
    "choices-advisor-multiselect",
    "改完了，测试通过。",
    advisorPayload(
      ["challenge", "回归没验证", "回归测试覆盖了吗？"],
      ["next", "跑完整测试", "跑一遍完整测试"],
      ["angle", "收窄范围", "只改登录页会怎样？"],
    ),
  );
  const first = view.strip.getByRole("button", { name: /回归没验证/ });
  const second = view.strip.getByRole("button", { name: /跑完整测试/ });
  const third = view.strip.getByRole("button", { name: /收窄范围/ });

  await expect.element(first).toHaveAttribute("aria-pressed", "false");
  await expect.element(third).toHaveAttribute("aria-pressed", "false");

  // 先点第 3 枚再点第 1 枚：快捷条保持显示，合并编号仍按按钮显示顺序排列。
  await third.click();
  await expect.element(third).toHaveAttribute("aria-pressed", "true");
  await expect.element(view.editor).toHaveTextContent("只改登录页会怎样？");
  await expect.element(view.strip).toBeVisible();

  await first.click();
  await expect.element(first).toHaveAttribute("aria-pressed", "true");
  await expect.element(third).toHaveAttribute("aria-pressed", "true");
  await expect.element(second).toHaveAttribute("aria-pressed", "false");
  await expect.element(view.strip).toBeVisible();
  expect([...view.editor.element().querySelectorAll("p")].map((p) => p.textContent)[0]).toBe(
    "请逐条回应以下几点：",
  );
  expect([...view.editor.element().querySelectorAll("ol li")].map((li) => li.textContent)).toEqual([
    "回归测试覆盖了吗？",
    "只改登录页会怎样？",
  ]);

  // 取消第 3 枚：回到第 1 枚的 fill 原文（不再带编号列表头）。
  await third.click();
  await expect.element(third).toHaveAttribute("aria-pressed", "false");
  await expect.element(first).toHaveAttribute("aria-pressed", "true");
  await expect.element(view.strip).toBeVisible();
  expect(view.editor.element().querySelectorAll("ol")).toHaveLength(0);
  await expect.element(view.editor).toHaveTextContent("回归测试覆盖了吗？");

  // 取消第 1 枚：清空输入框，快捷条保持显示。
  await first.click();
  await expect.element(first).toHaveAttribute("aria-pressed", "false");
  await expect.element(view.strip).toBeVisible();
  expect(view.editor.element().textContent).toBe("");
  expect(view.sent()).toHaveLength(0);
});

it("全部按钮支持全选与全不选切换", async () => {
  await using view = await openThread(
    "choices-advisor-toggle-all",
    "改完了。",
    advisorPayload(
      ["challenge", "回归没验证", "回归测试覆盖了吗？"],
      ["next", "跑完整测试", "跑一遍完整测试"],
    ),
  );
  const first = view.strip.getByRole("button", { name: /回归没验证/ });
  const second = view.strip.getByRole("button", { name: /跑完整测试/ });
  const mergeButton = view.strip.getByRole("button", { name: /全部\s*合并 2 条/ });

  // 只选 1 枚时再点「全部」：全选所有顾问按钮。
  await first.click();
  await expect.element(mergeButton).toHaveAttribute("aria-pressed", "false");
  await mergeButton.click();
  await expect.element(first).toHaveAttribute("aria-pressed", "true");
  await expect.element(second).toHaveAttribute("aria-pressed", "true");
  await expect.element(mergeButton).toHaveAttribute("aria-pressed", "true");
  expect([...view.editor.element().querySelectorAll("ol li")].map((li) => li.textContent)).toEqual([
    "回归测试覆盖了吗？",
    "跑一遍完整测试",
  ]);

  // 已全选时再点「全部」：全部取消并清空输入框。
  await mergeButton.click();
  await expect.element(first).toHaveAttribute("aria-pressed", "false");
  await expect.element(second).toHaveAttribute("aria-pressed", "false");
  await expect.element(mergeButton).toHaveAttribute("aria-pressed", "false");
  await expect.element(view.strip).toBeVisible();
  expect(view.editor.element().textContent).toBe("");
  expect(view.sent()).toHaveLength(0);
});

it("选中顾问建议后手动改动输入框文字则快捷条收起，清空后恢复未选中状态", async () => {
  await using view = await openThread(
    "choices-advisor-manual-edit",
    "改完了。",
    advisorPayload(
      ["challenge", "回归没验证", "回归测试覆盖了吗？"],
      ["next", "跑完整测试", "跑一遍完整测试"],
    ),
  );
  const first = view.strip.getByRole("button", { name: /回归没验证/ });
  await first.click();
  await expect.element(view.strip).toBeVisible();

  // 手动追加文字：快捷条收起；退格回退到原文本也不重开。
  await userEvent.click(view.editor);
  await userEvent.keyboard("补充");
  await expect.element(view.strip).not.toBeInTheDocument();
  await userEvent.keyboard("{Backspace}{Backspace}");
  await expect.element(view.strip).not.toBeInTheDocument();

  // 清空输入框后重新出现，且顾问按钮为未选中态。
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await expect.element(view.strip).toBeVisible();
  await expect.element(first).toHaveAttribute("aria-pressed", "false");
});

it("没有回复选项且有 2 枚以上顾问时，Tab 触发前置合并按钮切换全选与全清", async () => {
  await using view = await openThread(
    "choices-advisor-tab-merge",
    "改完了。",
    advisorPayload(
      ["challenge", "回归没验证", "回归测试覆盖了吗？"],
      ["next", "跑完整测试", "跑一遍完整测试"],
    ),
  );
  const mergeButton = view.strip.getByRole("button", { name: /全部\s*合并 2 条/ });
  const first = view.strip.getByRole("button", { name: /回归没验证/ });
  const second = view.strip.getByRole("button", { name: /跑完整测试/ });

  await second.click();
  await expect.element(second).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(view.editor);
  await userEvent.keyboard("{Tab}");

  await expect.element(mergeButton).toHaveAttribute("aria-pressed", "true");
  await expect.element(first).toHaveAttribute("aria-pressed", "true");
  await expect.element(second).toHaveAttribute("aria-pressed", "true");
  expect([...view.editor.element().querySelectorAll("ol li")].map((li) => li.textContent)).toEqual([
    "回归测试覆盖了吗？",
    "跑一遍完整测试",
  ]);

  await userEvent.keyboard("{Tab}");
  await expect.element(mergeButton).toHaveAttribute("aria-pressed", "false");
  await expect.element(first).toHaveAttribute("aria-pressed", "false");
  await expect.element(second).toHaveAttribute("aria-pressed", "false");
  expect(view.editor.element().textContent).toBe("");
  expect(view.sent()).toHaveLength(0);
});

it("同时存在顾问按钮与「按推荐」时，Tab 填入「按推荐」且不发送", async () => {
  await using view = await openThread(
    "choices-advisor-pending-tab",
    ONLY_PENDING,
    advisorPayload(
      ["challenge", "回归没验证", "回归测试覆盖了吗？"],
      ["next", "跑完整测试", "跑一遍完整测试"],
    ),
  );
  await expect.element(view.strip.getByRole("button", { name: /全部\s*合并 2 条/ })).toBeVisible();
  await userEvent.click(view.editor);
  await userEvent.keyboard("{Tab}");
  await expect.element(view.editor).toHaveTextContent("按推荐");
  expect(view.sent()).toHaveLength(0);
});

it("同时存在顾问按钮与标号选项时，Tab 等同点第一个回复选项，填入原文且不发送", async () => {
  await using view = await openThread(
    "choices-advisor-listed-tab",
    LISTED,
    advisorPayload(
      ["challenge", "回归没验证", "回归测试覆盖了吗？"],
      ["next", "跑完整测试", "跑一遍完整测试"],
    ),
  );
  await expect.element(view.strip.getByRole("button", { name: /全部\s*合并 2 条/ })).toBeVisible();
  await userEvent.click(view.editor);
  await userEvent.keyboard("{Tab}");
  expect(view.editor.element().textContent).toBe("选 甲：（推荐）只改检查");
  await expect
    .element(view.strip.getByRole("button", { name: /^甲/ }))
    .toHaveAttribute("aria-pressed", "true");
  expect(view.sent()).toHaveLength(0);
});

it("规则按钮与顾问按钮共存时，先点顾问再点选项会整段替换并取消顾问选中，点「按推荐」则发送", async () => {
  await using view = await openThread(
    "choices-advisor-then-rule",
    LISTED,
    advisorPayload(["challenge", "漏了回滚", "两个方案都没说怎么回滚？"]),
  );
  const challenge = view.strip.getByRole("button", { name: /反问/ });
  await challenge.click();
  await expect.element(challenge).toHaveAttribute("aria-pressed", "true");
  await expect.element(view.editor).toHaveTextContent("两个方案都没说怎么回滚？");

  const option = view.strip.getByRole("button", { name: /^乙/ });
  await option.click();
  await expect.element(view.editor).toHaveTextContent("选 乙：再拦一道");
  expect(view.editor.element().textContent).not.toContain("回滚");
  await expect.element(challenge).toHaveAttribute("aria-pressed", "false");
  await expect.element(option).toHaveAttribute("aria-pressed", "true");
  expect(view.sent()).toHaveLength(0);

  await view.strip.getByRole("button", { name: "按推荐", exact: true }).click();
  await vi.waitFor(() => expect(view.sent()).toHaveLength(1));
  expect(JSON.stringify(view.sent()[0])).toContain("按推荐");
});
