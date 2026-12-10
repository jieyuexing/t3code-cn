import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { makeThreadFixture } from "~/test-fixtures";
import type { Thread } from "~/types";
import { render } from "../../../test/render";
import { ThreadTagsDialog } from "./ThreadTagsDialog";
import { useAutoTagRulesStore } from "./autoTagRulesStore.cn";

function withTags(thread: Thread, tags: ReadonlyArray<string>): Thread {
  return { ...thread, source: { ...thread.source, tags } };
}

vi.mock("~/state/use-orchestration-command", { spy: true });

const ENV_A = EnvironmentId.make("environment-a");
const PROJECT_A = ProjectId.make("project-a");

function installNeutralAutoTagRules(stack: DisposableStack) {
  useAutoTagRulesStore.getState().setRulesForTest([
    {
      tag: "WORK",
      titlePatterns: [
        "^\\d{4}_(?:[A-Za-z][A-Za-z0-9]*-\\d+\\s+)?(?:demo-ops|acme|batch|work)(?![A-Za-z0-9-])",
        "(?<![a-z0-9])(?:ACME|DEMO)-\\d+(?![a-z0-9])",
      ],
      projectNamePatterns: ["^demo-work$"],
    },
  ]);
  stack.defer(() => useAutoTagRulesStore.getState().resetForTest());
}

it("displays current non-internal tags, validates cn: input, adds and toggles tags without closing", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const setTagMock = vi.fn().mockResolvedValue({ _tag: "Success", value: { sequence: 1 } });
  vi.mocked(useOrchestrationCommand).mockImplementation((command) => {
    if (command === threadEnvironment.setTag) return setTagMock as never;
    return vi.fn().mockResolvedValue({ _tag: "Success" }) as never;
  });

  const initialThread = withTags(
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-1"),
      projectId: PROJECT_A,
      title: "测试标签会话",
    }),
    ["cn:favorite", "WorkItem"],
  );
  const peerThread = withTags(
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-2"),
      projectId: PROJECT_A,
      title: "同行会话",
    }),
    ["已有标签"],
  );

  function Harness() {
    const [open, setOpen] = useState(true);
    const [tags, setTags] = useState<ReadonlyArray<string>>(initialThread.source.tags ?? []);

    vi.mocked(useOrchestrationCommand).mockImplementation((command) => {
      if (command !== threadEnvironment.setTag) {
        return vi.fn().mockResolvedValue({ _tag: "Success" }) as never;
      }
      return (async (payload: {
        environmentId: EnvironmentId;
        input: { threadId: ThreadId; tag: string; tagged: boolean };
      }) => {
        setTagMock(payload);
        setTags((prev) =>
          payload.input.tagged
            ? [...prev, payload.input.tag]
            : prev.filter((item) => item !== payload.input.tag),
        );
        return { _tag: "Success", value: { sequence: 1 } };
      }) as never;
    });

    const liveThread = withTags(initialThread, tags);
    return (
      <ThreadTagsDialog
        open={open}
        onOpenChange={setOpen}
        thread={liveThread}
        allThreads={[liveThread, peerThread]}
      />
    );
  }

  await using screen = await render(<Harness />);

  await expect.element(screen.getByText("测试标签会话")).toBeVisible();
  await expect.element(screen.getByText("#WorkItem")).toBeVisible();
  expect(screen.container.textContent).not.toContain("cn:favorite");
  await expect.element(screen.getByRole("button", { name: "已有标签" })).toBeVisible();

  const input = screen.getByPlaceholder("输入新标签，回车添加…");
  await userEvent.fill(input, "cn:secret");
  await userEvent.click(screen.getByRole("button", { name: "添加" }));
  await expect.element(screen.getByRole("alert")).toHaveTextContent("不能使用系统保留前缀 cn:");
  expect(setTagMock).not.toHaveBeenCalled();

  await userEvent.clear(input);
  await userEvent.fill(input, "新标签");
  await userEvent.click(screen.getByRole("button", { name: "添加" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(1));
  expect(setTagMock).toHaveBeenLastCalledWith({
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "新标签", tagged: true },
  });
  await expect.element(screen.getByText("#新标签")).toBeVisible();
  await expect.element(input).toHaveValue("");

  // Quick-toggle suggestion adds WORK and keeps dialog open
  await userEvent.click(screen.getByRole("button", { name: "WORK" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(2));
  expect(setTagMock).toHaveBeenLastCalledWith({
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "WORK", tagged: true },
  });
  await expect
    .element(screen.getByRole("button", { name: "WORK" }))
    .toHaveAttribute("aria-pressed", "true");

  // Removing via × sends exact stored spelling
  await userEvent.click(screen.getByRole("button", { name: "移除标签 WorkItem" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(3));
  expect(setTagMock).toHaveBeenLastCalledWith({
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "WorkItem", tagged: false },
  });
  await expect.element(screen.getByText("#WorkItem")).not.toBeInTheDocument();
});

it("shows auto tags with 自动 badge, persists cn:untag:* suppression on removal, and restores via button or suggestion", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const setTagMock = vi.fn();
  const initialThread = withTags(
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-auto"),
      projectId: PROJECT_A,
      title: "1204_ACME-564 t3code-cn 巡检",
    }),
    [],
  );

  function Harness() {
    const [open, setOpen] = useState(true);
    const [tags, setTags] = useState<ReadonlyArray<string>>([]);

    vi.mocked(useOrchestrationCommand).mockImplementation((command) => {
      if (command !== threadEnvironment.setTag) {
        return vi.fn().mockResolvedValue({ _tag: "Success" }) as never;
      }
      return (async (payload: {
        environmentId: EnvironmentId;
        input: { threadId: ThreadId; tag: string; tagged: boolean };
      }) => {
        setTagMock(payload);
        setTags((prev) =>
          payload.input.tagged
            ? [...prev, payload.input.tag]
            : prev.filter((item) => item !== payload.input.tag),
        );
        return { _tag: "Success", value: { sequence: 1 } };
      }) as never;
    });

    const liveThread = withTags(initialThread, tags);
    return (
      <ThreadTagsDialog
        open={open}
        onOpenChange={setOpen}
        thread={liveThread}
        projectTitle="jieyuexing-universe"
        allThreads={[liveThread]}
        projectTitleOf={() => "jieyuexing-universe"}
      />
    );
  }

  await using screen = await render(<Harness />);

  await expect.element(screen.getByText("#WORK")).toBeVisible();
  const currentTagsContainer = document.querySelector("[data-thread-current-tags]");
  expect(currentTagsContainer).not.toBeNull();
  expect(currentTagsContainer!.textContent).toContain("#WORK");
  expect(currentTagsContainer!.textContent).toContain("#T3");
  expect(currentTagsContainer!.textContent).toContain("#定时");
  expect(currentTagsContainer!.textContent).not.toContain("#总仓");
  expect(currentTagsContainer!.textContent).toContain("自动");

  // Remove auto #WORK -> stores cn:untag:work
  await userEvent.click(screen.getByRole("button", { name: "移除标签 WORK" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(1));
  expect(setTagMock).toHaveBeenLastCalledWith({
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:untag:work", tagged: true },
  });
  await expect.element(screen.getByText("#WORK")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "恢复自动标签" })).toBeVisible();

  // Restore via 恢复自动标签 -> clears cn:untag:work
  await userEvent.click(screen.getByRole("button", { name: "恢复自动标签" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(2));
  expect(setTagMock).toHaveBeenLastCalledWith({
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:untag:work", tagged: false },
  });
  await expect.element(screen.getByText("#WORK")).toBeVisible();
  expect(document.querySelector("[data-thread-suppressed-auto-tags]")).toBeNull();

  // Remove auto #T3 and re-enable via suggestion toggle -> only removes cn:untag:t3
  await userEvent.click(screen.getByRole("button", { name: "移除标签 T3" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(3));
  expect(setTagMock).toHaveBeenLastCalledWith({
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:untag:t3", tagged: true },
  });

  await userEvent.click(screen.getByRole("button", { name: "T3" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(4));
  expect(setTagMock).toHaveBeenLastCalledWith({
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:untag:t3", tagged: false },
  });
  await expect.element(screen.getByText("#T3")).toBeVisible();

  // Manual spelling override after removing auto #T3: removes cn:untag:t3 and writes lowercase t3
  await userEvent.click(screen.getByRole("button", { name: "移除标签 T3" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(5));
  const input = screen.getByPlaceholder("输入新标签，回车添加…");
  await userEvent.fill(input, "t3");
  await userEvent.click(screen.getByRole("button", { name: "添加" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(7));
  expect(setTagMock).toHaveBeenNthCalledWith(6, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:untag:t3", tagged: false },
  });
  expect(setTagMock).toHaveBeenNthCalledWith(7, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "t3", tagged: true },
  });
  await expect.element(screen.getByText("#t3")).toBeVisible();
});

it("deletes cn:auto:* marker, writes cn:untag:*, shows recovery row, and restores server auto tags", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const setTagMock = vi.fn();
  const initialThread = withTags(
    makeThreadFixture({
      environmentId: ENV_A,
      id: ThreadId.make("t-server-auto"),
      projectId: PROJECT_A,
      title: "普通标题排查",
    }),
    ["WORK", "cn:auto:work"],
  );

  function Harness() {
    const [open, setOpen] = useState(true);
    const [tags, setTags] = useState<ReadonlyArray<string>>(initialThread.source.tags ?? []);

    vi.mocked(useOrchestrationCommand).mockImplementation((command) => {
      if (command !== threadEnvironment.setTag) {
        return vi.fn().mockResolvedValue({ _tag: "Success" }) as never;
      }
      return (async (payload: {
        environmentId: EnvironmentId;
        input: { threadId: ThreadId; tag: string; tagged: boolean };
      }) => {
        setTagMock(payload);
        setTags((prev) =>
          payload.input.tagged
            ? [...prev, payload.input.tag]
            : prev.filter((item) => item !== payload.input.tag),
        );
        return { _tag: "Success", value: { sequence: 1 } };
      }) as never;
    });

    const liveThread = withTags(initialThread, tags);
    return (
      <ThreadTagsDialog
        open={open}
        onOpenChange={setOpen}
        thread={liveThread}
        projectTitle="jieyuexing-universe"
        allThreads={[liveThread]}
        projectTitleOf={() => "jieyuexing-universe"}
      />
    );
  }

  await using screen = await render(<Harness />);

  const currentTagsContainer = document.querySelector("[data-thread-current-tags]");
  expect(currentTagsContainer?.textContent).toContain("#WORK");
  expect(currentTagsContainer?.textContent).toContain("自动");

  await userEvent.click(screen.getByRole("button", { name: "移除标签 WORK" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(3));
  expect(setTagMock).toHaveBeenNthCalledWith(1, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "WORK", tagged: false },
  });
  expect(setTagMock).toHaveBeenNthCalledWith(2, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:auto:work", tagged: false },
  });
  expect(setTagMock).toHaveBeenNthCalledWith(3, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:untag:work", tagged: true },
  });

  await expect.element(screen.getByText("#WORK")).not.toBeInTheDocument();
  const suppressedRow = document.querySelector("[data-thread-suppressed-auto-tags]");
  expect(suppressedRow?.textContent).toContain("#WORK");
  await expect.element(screen.getByRole("button", { name: "恢复自动标签" })).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "恢复自动标签" }));
  await vi.waitFor(() => expect(setTagMock).toHaveBeenCalledTimes(6));
  expect(setTagMock).toHaveBeenNthCalledWith(4, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:untag:work", tagged: false },
  });
  expect(setTagMock).toHaveBeenNthCalledWith(5, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "WORK", tagged: true },
  });
  expect(setTagMock).toHaveBeenNthCalledWith(6, {
    environmentId: ENV_A,
    input: { threadId: initialThread.id, tag: "cn:auto:work", tagged: true },
  });
  await expect.element(screen.getByText("#WORK")).toBeVisible();
});
