import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import * as AsyncResult from "effect/reactivity/AsyncResult";
import { makeThreadFixture } from "~/test-fixtures";
import type { Thread } from "~/types";
import { render } from "../../../test/render";
import { ThreadTagsDialogView } from "./ThreadTagsDialog";
import { useAutoTagRulesStore } from "./autoTagRulesStore.cn";

function withTags(thread: Thread, tags: ReadonlyArray<string>): Thread {
  return { ...thread, source: { ...thread.source, tags } };
}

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

interface TagWrite {
  environmentId: EnvironmentId;
  input: { threadId: ThreadId; tag: string; tagged: boolean };
}

function TagEditor({
  initialThread,
  peer,
  onWrite,
  projectTitle,
}: {
  initialThread: Thread;
  peer?: Thread;
  onWrite: (write: TagWrite) => void | Promise<void>;
  projectTitle?: string;
}) {
  const [open, setOpen] = useState(true);
  const [tags, setTags] = useState<ReadonlyArray<string>>(initialThread.source.tags ?? []);
  const thread = withTags(initialThread, tags);
  return (
    <ThreadTagsDialogView
      open={open}
      onOpenChange={setOpen}
      thread={thread}
      projectTitle={projectTitle}
      projectTitleOf={() => projectTitle}
      allThreads={peer ? [thread, peer] : [thread]}
      setThreadTag={async ({ environmentId, threadId }, tag, tagged) => {
        await onWrite({ environmentId, input: { threadId, tag, tagged } });
        setTags((prev) =>
          tagged ? [...new Set([...prev, tag])] : prev.filter((item) => item !== tag),
        );
        return AsyncResult.success({ sequence: 1 });
      }}
    />
  );
}

it("displays current non-internal tags, validates cn: input, adds and toggles tags without closing", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const setTagMock = vi.fn();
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

  await using screen = await render(
    <TagEditor initialThread={initialThread} onWrite={setTagMock} peer={peerThread} />,
  );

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

it.each([
  {
    initialTags: ["保留"],
    inputValue: "ETECH",
    submitWithEnter: false,
    suppression: null,
    removals: [],
  },
  {
    initialTags: ["保留", "eTeCH", "CN:AUTO:ETECH", "CN:UNTAG:eTeCh"],
    inputValue: "#etech",
    submitWithEnter: true,
    suppression: "CN:UNTAG:eTeCh",
    removals: ["eTeCH", "CN:AUTO:ETECH"],
  },
])("手动添加 ETECH 后可用常用标签撤标和重加 $inputValue", async (fixture) => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const changes: Array<{ tag: string; tagged: boolean }> = [];
  const firstWrite = Promise.withResolvers<void>();
  const initialThread = makeThreadFixture({ environmentId: ENV_A, projectId: PROJECT_A });

  await using screen = await render(
    <TagEditor
      initialThread={withTags(initialThread, fixture.initialTags)}
      onWrite={async ({ input }) => {
        changes.push({ tag: input.tag, tagged: input.tagged });
        if (changes.length === 1) await firstWrite.promise;
      }}
    />,
  );
  const current = screen.getByText("#ETECH", { exact: true });
  await expect.element(current).not.toBeInTheDocument();
  const input = screen.getByPlaceholder("输入新标签，回车添加…");
  const addButton = screen.getByRole("button", { name: "添加" });
  await userEvent.fill(input, fixture.inputValue);
  if (fixture.submitWithEnter) await userEvent.keyboard("{Enter}");
  else await userEvent.click(addButton);
  const quickTag = screen.getByRole("button", { name: "ETECH", exact: true });
  await expect.element(addButton).toBeDisabled();
  await expect.element(quickTag).toBeDisabled();
  expect(changes).toEqual([{ tag: "cn:company", tagged: true }]);
  firstWrite.resolve();
  await expect.element(current).toBeVisible();
  await expect.element(input).toHaveValue("");
  const expectedAdd = [
    { tag: "cn:company", tagged: true },
    ...(fixture.suppression ? [{ tag: fixture.suppression, tagged: false }] : []),
    { tag: "ETECH", tagged: true },
    ...fixture.removals.map((tag) => ({ tag, tagged: false })),
  ];
  expect(changes).toEqual(expectedAdd);

  await userEvent.click(quickTag);
  await expect.element(current).not.toBeInTheDocument();
  await userEvent.click(quickTag);
  await expect.element(current).toBeVisible();
  await expect.element(screen.getByText("#保留", { exact: true })).toBeVisible();
  expect(changes.slice(expectedAdd.length)).toEqual([
    { tag: "cn:untag:etech", tagged: true },
    { tag: "ETECH", tagged: false },
    { tag: "cn:untag:etech", tagged: false },
    { tag: "ETECH", tagged: true },
  ]);
});

it("输入已有的自动 ETECH 可直接改为手动", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const thread = withTags(
    makeThreadFixture({ environmentId: ENV_A, projectId: PROJECT_A, title: "核对事项" }),
    ["cn:company", "cn:auto-visible:etech", "ETECH"],
  );
  const writes: TagWrite[] = [];
  await using screen = await render(
    <TagEditor
      initialThread={thread}
      onWrite={(write) => {
        writes.push(write);
      }}
    />,
  );
  const badge = screen.getByText("自动", { exact: true });
  await expect.element(badge).toBeVisible();
  await userEvent.fill(screen.getByPlaceholder("输入新标签，回车添加…"), "etech");
  await userEvent.keyboard("{Enter}");
  await expect.element(badge).not.toBeInTheDocument();
  await expect.element(screen.getByText("#ETECH")).toBeVisible();
  expect(writes.map(({ input }) => [input.tag, input.tagged])).toEqual([
    ["cn:auto-visible:etech", false],
  ]);
});

it("自动 ETECH 可撤标，重新添加后不再显示自动标记", async () => {
  using stack = new DisposableStack();
  installNeutralAutoTagRules(stack);
  const thread = withTags(
    makeThreadFixture({ environmentId: ENV_A, projectId: PROJECT_A, title: "核对事项" }),
    ["cn:company", "cn:auto-visible:etech", "ETECH"],
  );
  const writes: TagWrite[] = [];
  await using screen = await render(
    <TagEditor
      initialThread={thread}
      onWrite={(write) => {
        writes.push(write);
      }}
    />,
  );
  const badge = screen.getByText("自动", { exact: true });
  await expect.element(badge).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "移除标签 ETECH" }));
  await expect.element(screen.getByText("#ETECH")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "ETECH", exact: true }));
  await expect.element(screen.getByText("#ETECH")).toBeVisible();
  await expect.element(badge).not.toBeInTheDocument();
  expect(writes.map(({ input }) => [input.tag, input.tagged])).toEqual([
    ["cn:untag:etech", true],
    ["ETECH", false],
    ["cn:auto-visible:etech", false],
    ["cn:untag:etech", false],
    ["ETECH", true],
  ]);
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

  await using screen = await render(
    <TagEditor
      initialThread={initialThread}
      onWrite={setTagMock}
      projectTitle="jieyuexing-universe"
    />,
  );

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

  await using screen = await render(
    <TagEditor
      initialThread={initialThread}
      onWrite={setTagMock}
      projectTitle="jieyuexing-universe"
    />,
  );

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
