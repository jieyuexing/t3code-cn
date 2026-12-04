import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type NeedsYouGtd,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { NeedsYouEntry } from "../needsYou/needsYou.logic";
import { InboxPage } from "./InboxPage";

const mocks = vi.hoisted(() => ({
  entries: [] as ReadonlyArray<NeedsYouEntry>,
  projects: [] as ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly workspaceRoot: string;
  }>,
  shells: {} as Record<string, { readonly id: ThreadId; readonly title: string }>,
  environments: [] as ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>,
  connectedIds: [] as ReadonlyArray<EnvironmentId>,
  primaryEnvId: null as EnvironmentId | null,
  commands: {} as Record<string, ReturnType<typeof vi.fn>>,
  hostCall: vi.fn(),
  activate: vi.fn(),
  copy: vi.fn(),
}));

vi.mock("~/components/ChatView", () => ({
  default: (props: { readonly environmentId: string; readonly threadId: string }) => (
    <div
      data-testid="mock-chat-view"
      data-environment-id={props.environmentId}
      data-thread-id={props.threadId}
    >
      Preview {props.threadId}
    </div>
  ),
}));
vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/entities")>()),
  useProjects: () => mocks.projects,
  useQuietThreadShell: (ref: { readonly threadId: string } | null) =>
    ref === null ? null : (mocks.shells[ref.threadId] ?? null),
}));
vi.mock("~/state/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/shell")>()),
  useEnvironmentShellHasSnapshot: () => true,
}));
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online",
    environments: mocks.environments,
    presentationById: new Map(),
  }),
  useConnectedEnvironmentIds: () => mocks.connectedIds,
  readPrimaryEnvironmentId: () => mocks.primaryEnvId,
}));
vi.mock("../needsYou/useNeedsYou", () => ({
  useNeedsYou: () => mocks.entries,
}));
vi.mock("../usePluginHost", () => ({
  usePluginHostCall: () => mocks.hostCall,
}));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({
    capabilities: { canOpenDefault: true },
    activate: mocks.activate,
  }),
}));
vi.mock("~/hooks/useCopyToClipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useCopyToClipboard")>()),
  writeTextToClipboard: async (text: string) => {
    mocks.copy(text);
    return true;
  },
}));
vi.mock("~/state/threads", () => ({
  threadEnvironment: {
    snooze: { id: "snooze" },
    settle: { id: "settle" },
    respondToApproval: { id: "respondToApproval" },
    startTurn: { id: "startTurn" },
  },
  environmentThreadShells: { threadShellAtom: () => "shell" },
}));
vi.mock("~/rpc/atomRegistry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/rpc/atomRegistry")>();
  return {
    ...actual,
    appAtomRegistry: {
      ...actual.appAtomRegistry,
      get: (atom: unknown) =>
        atom === "shell"
          ? { runtimeMode: "full-access" }
          : actual.appAtomRegistry.get(atom as never),
    },
  };
});
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: (command: { id: string }) => mocks.commands[command.id],
}));

const ENV_A = EnvironmentId.make("environment-a");
const SOURCE_UUID = "2756bac6-cb25-46d8-9777-39732a4d3973";

const makeEntry = (
  threadId: string,
  title: string,
  kind: NeedsYouEntry["kind"],
  over: Partial<NeedsYouEntry["thread"]> = {},
): NeedsYouEntry => ({
  kind,
  text: `${title} 摘要`,
  thread: {
    threadId,
    title,
    project: null,
    status: kind === "approval" ? "approval" : kind === "failed" ? "failed" : "done",
    request: null,
    requestId: kind === "approval" ? RuntimeRequestId.make(`req-${threadId}`) : null,
    lastTurnCompletedAt: "2026-12-04T08:00:00.000Z",
    waitingSince: "2026-12-04T08:00:00.000Z",
    ...over,
  },
});

const gtdDigest: NeedsYouGtd = {
  available: true,
  overdue: [
    {
      file: "host/docs/A.md",
      line: 3,
      date: "2026-12-01",
      daysLeft: -3,
      section: "逾期",
      excerpt: "处理逾期工单",
    },
  ],
  upcoming: [],
  topics: [
    {
      topic: "跟进 GWH 发布单",
      thread: `t3-thread://${SOURCE_UUID}`,
      capturedAt: "2026-12-03 10:00",
      status: "pending",
    },
  ],
  orphans: [
    {
      date: "2026-12-03",
      repo: "skills",
      file: "skills/note.md",
      subject: "feat: 孤儿笔记",
    },
  ],
  recentLinkedCount: 1,
  privateCount: 0,
  reposScanned: 10,
  errors: [],
  scannedAt: "2026-12-04T08:00:00.000Z",
};

function setup(entries: ReadonlyArray<NeedsYouEntry>) {
  mocks.entries = entries;
  mocks.environments = [{ environmentId: ENV_A, label: "Mac Mini" }];
  mocks.connectedIds = [ENV_A];
  mocks.primaryEnvId = ENV_A;
  mocks.projects = [
    {
      environmentId: ENV_A,
      id: ProjectId.make("proj-other"),
      workspaceRoot: "/Users/me/other",
    },
    {
      environmentId: ENV_A,
      id: ProjectId.make("proj-universe"),
      workspaceRoot: "/Users/me/jieyuexing-universe",
    },
  ];
  mocks.shells = Object.fromEntries([
    ...entries.map((item) => [
      item.thread.threadId,
      { id: ThreadId.make(item.thread.threadId), title: item.thread.title },
    ]),
    [SOURCE_UUID, { id: ThreadId.make(SOURCE_UUID), title: "GWH 来源线程" }],
  ]);
  mocks.hostCall.mockReset();
  mocks.hostCall.mockResolvedValue({ _tag: "Success", value: { value: gtdDigest } });
  mocks.activate.mockReset();
  mocks.copy.mockReset();
  const success = async () => ({ _tag: "Success", value: null });
  mocks.commands = {
    snooze: vi.fn(success),
    settle: vi.fn(success),
    respondToApproval: vi.fn(success),
    startTurn: vi.fn(success),
  };
}

it("filters All / ETECH / GTD buckets with accurate counts and loads GTD lazily", async () => {
  setup([
    makeEntry("t-etech", "GWH-123 登录修复", "reply", { project: "work" }),
    makeEntry("t-oss", "opencvs 支持认证", "approval", { project: "opencvs" }),
  ]);

  await using _screen = await render(<InboxPage />);

  await expect.element(page.getByRole("tab", { name: "全部 (2)" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "ETECH (1)" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "GTD" })).toBeVisible();
  expect(mocks.hostCall).not.toHaveBeenCalled();

  await userEvent.click(page.getByRole("tab", { name: "ETECH (1)" }));
  await expect.element(page.getByRole("list").getByText("GWH-123 登录修复")).toBeVisible();
  await expect
    .element(page.getByRole("list").getByText("opencvs 支持认证"))
    .not.toBeInTheDocument();

  await userEvent.click(page.getByRole("tab", { name: "GTD" }));
  await vi.waitFor(() => expect(mocks.hostCall).toHaveBeenCalledTimes(1));
  expect(mocks.hostCall).toHaveBeenCalledWith({
    _tag: "needsYouGtd",
    cwd: "/Users/me/jieyuexing-universe",
    dueDays: 30,
    recentDays: 14,
  });
  await expect.element(page.getByRole("tab", { name: "GTD (3)" })).toBeVisible();
  await expect.element(page.getByText("处理逾期工单")).toBeVisible();
  await expect.element(page.getByText("跟进 GWH 发布单")).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "打开线程" }));
  await expect.element(page.getByText(`Preview ${SOURCE_UUID}`)).toBeVisible();
});

it("switches the right preview pane when clicking rows without unmounting the list", async () => {
  setup([makeEntry("t-1", "第一条待决", "reply"), makeEntry("t-2", "第二条审批", "approval")]);

  await using _screen = await render(<InboxPage />);
  await expect.element(page.getByText("Preview t-1")).toBeVisible();

  await userEvent.click(page.getByRole("list").getByText("第二条审批"));
  await expect.element(page.getByText("Preview t-2")).toBeVisible();
  await expect.element(page.getByRole("list").getByText("第一条待决")).toBeVisible();
  await expect.element(page.getByRole("list").getByText("第二条审批")).toBeVisible();
});

it("handles j/k navigation and h/e/1 triage shortcuts", async () => {
  setup([
    makeEntry("t-reply", "回复线程", "reply"),
    makeEntry("t-approval", "审批线程", "approval"),
    makeEntry("t-other", "第三条待决", "failed"),
  ]);

  await using _screen = await render(<InboxPage />);
  await expect.element(page.getByText("Preview t-reply")).toBeVisible();

  await userEvent.keyboard("j");
  await expect.element(page.getByText("Preview t-approval")).toBeVisible();

  await userEvent.keyboard("k");
  await expect.element(page.getByText("Preview t-reply")).toBeVisible();

  await userEvent.keyboard("1");
  expect(mocks.commands.startTurn).toHaveBeenCalledWith({
    environmentId: ENV_A,
    input: expect.objectContaining({
      threadId: "t-reply",
      message: expect.objectContaining({ text: "按推荐" }),
    }),
  });
  await expect.element(page.getByText("Preview t-approval")).toBeVisible();

  await userEvent.keyboard("1");
  expect(mocks.commands.respondToApproval).toHaveBeenCalledWith({
    environmentId: ENV_A,
    input: {
      threadId: "t-approval",
      requestId: RuntimeRequestId.make("req-t-approval"),
      decision: "accept",
    },
  });
  await expect.element(page.getByText("Preview t-other")).toBeVisible();

  await userEvent.keyboard("k");
  await expect.element(page.getByText("Preview t-approval")).toBeVisible();

  await userEvent.keyboard("h");
  expect(mocks.commands.snooze).toHaveBeenCalledWith({
    environmentId: ENV_A,
    input: {
      threadId: "t-approval",
      snoozedUntil: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    },
  });
  await expect.element(page.getByText("Preview t-other")).toBeVisible();

  await userEvent.keyboard("e");
  expect(mocks.commands.settle).toHaveBeenCalledWith({
    environmentId: ENV_A,
    input: { threadId: "t-other" },
  });
});

it("invokes inline actions 按推荐, 收起, 稍后 when clicked", async () => {
  setup([makeEntry("t-a", "测试线程 A", "reply")]);

  await using _screen = await render(<InboxPage />);
  await userEvent.click(page.getByRole("button", { name: "按推荐" }));
  expect(mocks.commands.startTurn).toHaveBeenCalledTimes(1);

  await userEvent.click(page.getByRole("button", { name: "稍后" }));
  expect(mocks.commands.snooze).toHaveBeenCalledWith({
    environmentId: ENV_A,
    input: {
      threadId: "t-a",
      snoozedUntil: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    },
  });

  await userEvent.click(page.getByRole("button", { name: "收起" }));
  expect(mocks.commands.settle).toHaveBeenCalledWith({
    environmentId: ENV_A,
    input: { threadId: "t-a" },
  });
});

it("shows inline error when an action fails and keeps row selected", async () => {
  setup([makeEntry("t-fail", "失败测试线程", "reply")]);
  mocks.commands.settle = vi.fn(async () => AsyncResult.fail(new Error("网络超时")));

  await using _screen = await render(<InboxPage />);
  await userEvent.click(page.getByRole("button", { name: "收起" }));
  await expect.element(page.getByRole("alert")).toHaveTextContent("网络超时");
});
