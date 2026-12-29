// fork: 归档列表、研究子会话弹窗和工作流成员行的盾牌只认各会话自己的持久标记；看说明不勾选、不打开。
await vi.hoisted(() => import("../../../test/connectedEnvironment.cn"));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { EventId, MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  pushThreadEvent,
  threadWithHistory,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { makeThreadFixture } from "../../test-fixtures";
import { openResearchDialog } from "../researchThreads/researchDialog.cn";

const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
const PROTECTED_TEXT = "Model and device dispatch is restricted for this thread.";

const tagged = (name: string, tags: string[]): FakeThread => ({
  ...threadWithHistory(name, 1),
  tags,
});

async function mount(path: string, threads: ReadonlyArray<FakeThread>) {
  await page.viewport(1600, 1000);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment(threads));
  const screen = stack.use(await openApp(path));
  return { app: stack.move(), router: screen.router };
}

/** 打开会话会记一次查看，不算用户发起的操作。 */
const actions = () => dispatchedCommands().filter((command) => command.type !== "thread.visit");

/** 点击和键盘都只弹出说明。 */
async function readNote(shield: Element) {
  const note = page.getByText(PROTECTED_TEXT).first();
  await userEvent.click(shield);
  await expect.element(note).toBeVisible();
  await userEvent.keyboard("{Escape}");
  (shield as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(note).toBeVisible();
  await userEvent.keyboard("{Escape}");
}

const dialogRow = (title: string) => {
  const row = page.getByRole("dialog").getByText(title, { exact: true }).element().parentElement!;
  return { row, shield: row.querySelector("[data-company-shield]") };
};

/** 点行尾空白处，应当等同于点标题。 */
const clickRowEnd = (row: HTMLElement) =>
  userEvent.click(row, { position: { x: row.clientWidth - 4, y: row.clientHeight / 2 } });

const closeDialog = async () => {
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
};

it("shows each archived thread's own protection without opening its menu", async () => {
  const archived = (id: string, tags: string[]) => ({
    ...makeThreadFixture({ id: ThreadId.make(id), projectId: PROJECT_ID, title: id }).source,
    tags,
    archivedAt: AT,
  });
  using _archive = answerRpc(ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot, () =>
    Effect.succeed({
      schemaVersion: 1,
      snapshotSequence: 1,
      projects: [{ id: PROJECT_ID, title: "render", workspaceRoot: "/workspace/render" }],
      threads: [archived("Guarded archive", ["etech"]), archived("Plain archive", [])],
    }),
  );
  const { app } = await mount("/settings/archived", [threadWithHistory("open", 1)]);
  await using _app = app;
  await expect.element(page.getByText("Guarded archive", { exact: true })).toBeVisible();

  const shieldsIn = (title: string) =>
    [...document.querySelectorAll('[data-slot="settings-row"]')]
      .find((row) => row.textContent?.includes(title))!
      .querySelectorAll("[data-company-shield]");
  expect(shieldsIn("Plain archive")).toHaveLength(0);
  expect(shieldsIn("Guarded archive")).toHaveLength(1);

  await readNote(shieldsIn("Guarded archive")[0]!);
  expect(page.getByRole("menu").query()).toBeNull();
  expect(actions()).toHaveLength(0);
});

it("lets research rows explain protection without picking or attaching them", async () => {
  const lead = threadWithHistory("lead", 1);
  const vault = tagged("vault", ["cn:company"]);
  const { app } = await mount(`/${ENVIRONMENT_ID}/${lead.id}`, [
    lead,
    vault,
    tagged("open-child", [researchTagFor(lead.id), "etech"]),
    tagged("vault-child", [researchTagFor(vault.id), "cn:auto:etech"]),
    tagged("guarded", ["ETECH"]),
    tagged("plain", ["unrelated"]),
  ]);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for lead.")).toBeVisible();
  const open = (kind: "add" | "attach" | "summary", thread: FakeThread) =>
    openResearchDialog({ kind, threadRef: scopeThreadRef(ENVIRONMENT_ID, thread.id) });
  const checkbox = (name: string) => page.getByRole("dialog").getByRole("checkbox", { name });

  open("add", lead);
  await expect.element(checkbox("Thread guarded")).not.toBeChecked();
  expect(dialogRow("Thread plain").shield).toBeNull();
  await readNote(dialogRow("Thread guarded").shield!);
  await expect.element(checkbox("Thread guarded")).not.toBeChecked();
  await userEvent.click(page.getByRole("dialog").getByText("Thread guarded", { exact: true }));
  await expect.element(checkbox("Thread guarded")).toBeChecked();
  await clickRowEnd(dialogRow("Thread guarded").row);
  await expect.element(checkbox("Thread guarded")).not.toBeChecked();
  await closeDialog();

  // 主会话没有保护时带公司资料的子会话不可选，说明仍能看。
  open("summary", lead);
  await expect.element(checkbox("Thread open-child")).toBeDisabled();
  await readNote(dialogRow("Thread open-child").shield!);
  await expect.element(checkbox("Thread open-child")).not.toBeChecked();
  await closeDialog();

  open("summary", vault);
  await expect.element(checkbox("Thread vault-child")).toBeChecked();
  await readNote(dialogRow("Thread vault-child").shield!);
  await expect.element(checkbox("Thread vault-child")).toBeChecked();
  await closeDialog();

  const plain = tagged("plain", []);
  open("attach", plain);
  await expect.element(page.getByRole("dialog")).toBeVisible();
  const vaultRow = dialogRow("Thread vault");
  await readNote(vaultRow.shield!);
  await expect.element(page.getByRole("dialog")).toBeVisible();
  expect(actions()).toHaveLength(0);
  await clickRowEnd(vaultRow.row);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(actions()).not.toHaveLength(0));
});

it("marks only the protected members of a workflow", async () => {
  const lead = threadWithHistory("lead", 1);
  const coordinator: FakeThread = {
    ...threadWithHistory("coordinator", 1),
    providerSubagentOf: lead.id,
  };
  // 受保护的成员用旧标记和自动标记各一个；普通会话和记录未到的会话不画。
  const members = [
    { id: "legacy", tags: ["ETECH"], shields: 1 },
    { id: "auto", tags: ["cn:auto:etech"], shields: 1 },
    { id: "plain", tags: [], shields: 0 },
    { id: "missing", tags: undefined, shields: 0 },
  ];
  const { app, router } = await mount(`/${ENVIRONMENT_ID}/${lead.id}`, [
    lead,
    coordinator,
    ...members.flatMap((member) =>
      member.tags
        ? [{ ...tagged(member.id, member.tags), providerSubagentOf: coordinator.id }]
        : [],
    ),
  ]);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for lead.")).toBeVisible();

  const publishWorkflow = () =>
    pushThreadEvent({
      id: EventId.make("event-workflow"),
      type: "subagent.updated",
      threadId: lead.id,
      occurredAt: AT,
      payload: {
        id: NodeId.make("workflow"),
        threadId: lead.id,
        runId: RunId.make("lead-run-0"),
        parentNodeId: NodeId.make("root"),
        origin: "provider_native",
        createdBy: "agent",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerThreadId: null,
        childThreadId: coordinator.id,
        nativeTaskRef: null,
        prompt: "review",
        title: "Review workflow",
        model: null,
        status: "running",
        result: null,
        startedAt: AT,
        completedAt: null,
        updatedAt: AT,
        workflow: {
          phases: [],
          agents: members.map((member, index) => ({
            index,
            label: `Member ${member.id}`,
            childThreadId: ThreadId.make(member.id),
            state: "completed",
          })),
        },
      },
    });
  const expectShields = async (scope: string) => {
    for (const member of members) {
      await vi.waitFor(() => {
        const row = [...document.querySelectorAll(scope)].find(
          (element) =>
            !element.querySelector(scope) && element.textContent?.includes(`Member ${member.id}`),
        );
        expect(row, member.id).toBeDefined();
        expect(row!.querySelectorAll("[data-company-shield]"), member.id).toHaveLength(
          member.shields,
        );
      });
    }
    const note = () => document.querySelector("[data-company-shield-note]");
    await userEvent.hover(page.getByText("Member auto", { exact: true }));
    await vi.waitFor(() => expect(note()?.textContent).toContain(PROTECTED_TEXT));
    await userEvent.unhover(page.getByText("Member auto", { exact: true }));
    await vi.waitFor(() => expect(note()).toBeNull());
  };

  publishWorkflow();
  // 会话详情里的血缘行默认收起。
  await userEvent.click(page.getByRole("button", { name: "Expand Review workflow" }));
  await expectShields("li");
  useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, lead.id), "subagents");
  await expectShields('[data-testid="thread-subagents-panel"] [role="listitem"]');

  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: coordinator.id },
  });
  await expect.element(page.getByText("Answer 0 for coordinator.")).toBeVisible();
  pushThreadEvent({
    id: EventId.make("event-script"),
    type: "message.updated",
    threadId: coordinator.id,
    occurredAt: AT,
    payload: {
      id: MessageId.make("coordinator-user-0"),
      threadId: coordinator.id,
      runId: RunId.make("coordinator-run-0"),
      nodeId: null,
      role: "user",
      text: "review",
      workflowScript: true,
      attachments: [],
      streaming: false,
      createdBy: "agent",
      creationSource: "provider",
      createdAt: AT,
      updatedAt: AT,
    },
  });
  // 父会话要等协调者页面订阅上才收得到事件。
  await vi.waitFor(publishWorkflow);
  await expectShields("li");
});
