// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the Jira feed reads through RPC atoms that need a connected environment.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";

import { BrowserCompanionShell } from "~/browser/companion/BrowserCompanionShell.cn";
import { BrowserCompanionToggle } from "~/browser/companion/BrowserCompanionToggle.cn";
import { companionTabKey, useCompanionStore } from "~/browser/companion/companionStore.cn";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";

import { JiraFeedPanel } from "./JiraFeedPanel";
import { jiraEnvironmentView, useJiraFeedStore } from "./jiraFeedStore";
import { JIRA_TARGET } from "./jiraTarget";
import { useJiraRail } from "./useJiraRail";

const fixture = vi.hoisted(() => ({
  jiraTracker: {
    tracker: "jira",
    host: "jira.example.test",
    projectCount: 1,
    capabilities: null,
    configured: true,
    detail: null,
  },
  entries: {} as Record<string, ReadonlyArray<unknown>>,
  details: {} as Record<string, unknown>,
  results: {} as Record<string, unknown>,
  manual: false,
  gates: new Map<string, () => void>(),
  aborted: [] as string[],
  started: [] as string[],
  active: 0,
  peak: 0,
  navigate: vi.fn<(tabId: string, url: string) => Promise<void>>(async () => {}),
  openLink: vi.fn(async () => {}),
}));

vi.mock(import("~/state/issues"), async (original) => ({
  ...(await original()),
  useIssueList: ((targets: ReadonlyArray<{ environmentId: string }>) => ({
    answers: [
      [
        targets[0]!.environmentId,
        fixture.results[targets[0]!.environmentId] ?? {
          entries: fixture.entries[targets[0]!.environmentId] ?? [],
          errors: [],
          trackers: [fixture.jiraTracker],
          scopes: [{ projectId: "project-1", tracker: "jira", scope: "DEMO" }],
        },
      ],
    ],
    isPending: false,
    error: null,
    retry: () => {},
    refresh: () => {},
    reload: () => {},
    readAnswers: () => [],
  })) as never,
  issueEnvironment: {
    detail: (target: { input: { key: string } }) => ({ key: target.input.key }),
    comments: {},
    oweDetailRefresh: () => {},
  } as never,
}));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  executeAtomQuery: (async (
    _registry: unknown,
    atom: { key: string },
    options: { signal?: AbortSignal },
  ) => {
    fixture.started.push(atom.key);
    fixture.active += 1;
    fixture.peak = Math.max(fixture.peak, fixture.active);
    if (fixture.manual) {
      await new Promise<void>((resolve) => {
        fixture.gates.set(atom.key, resolve);
        options.signal?.addEventListener("abort", () => {
          fixture.aborted.push(atom.key);
          resolve();
        });
      });
    }
    fixture.active -= 1;
    const detail = fixture.details[atom.key];
    return detail === undefined ? { _tag: "Failure" } : { _tag: "Success", value: detail };
  }) as never,
}));
vi.mock(import("~/previewStateStore"), async (original) => {
  const state = {
    activeTabId: "tab-1",
    serverEpoch: null,
    desktopByTabId: {},
    sessions: {
      "tab-1": {
        tabId: "tab-1",
        runtime: "desktop",
        navStatus: { _tag: "Success", url: "https://pages.example.test/a", title: "A" },
      },
    },
  };
  return {
    ...(await original()),
    useThreadPreviewState: (() => state) as never,
    readThreadPreviewState: (() => state) as never,
  };
});
vi.mock(import("~/components/preview/previewBridge"), () => ({
  previewBridge: { navigate: fixture.navigate } as never,
}));
vi.mock(import("~/browser/useOpenLink"), async (original) => ({
  ...(await original()),
  useOpenLink: (() => fixture.openLink) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: (() => ({ projectId: "project-1", worktreePath: "/work/repo" })) as never,
  useProject: (() => ({ workspaceRoot: "/work/root" })) as never,
}));
vi.mock(import("./useEnvironmentHasIssues"), () => ({ useEnvironmentHasIssues: () => true }));

const env1 = EnvironmentId.make("env-1");
const env2 = EnvironmentId.make("env-2");
const threadRef = { environmentId: env1, threadId: ThreadId.make("t-1") };
const tabKey = companionTabKey(threadRef, "tab-1");

const entry = (key: string, title: string, commentCount = 0) => ({
  tracker: "jira",
  host: "jira.example.test",
  scope: "DEMO",
  key,
  displayKey: key,
  title,
  url: `https://jira.example.test/browse/${key}`,
  state: { category: "open", name: "处理中" },
  updatedAt: "2026-01-01T00:00:00.000Z",
  commentCount,
  assignees: [],
  labels: [{ name: "priority:Major", color: null }],
  projectId: "project-1",
  projectTitle: "Demo",
});

const commented = (body: string, login = "alice") => ({
  comments: [
    {
      id: "c-old",
      author: { login: "old", name: null, avatarUrl: null },
      body: "旧评论",
      createdAt: "2026-01-01T00:00:00.000Z",
      url: null,
    },
    {
      id: "c-new",
      author: { login, name: null, avatarUrl: null },
      body,
      createdAt: "2026-01-02T00:00:00.000Z",
      url: null,
    },
  ],
  commentsCursor: null,
});

function reset() {
  useCompanionStore.getState().resetForTest();
  useJiraFeedStore.setState({ reads: {} });
  fixture.entries = {};
  fixture.details = {};
  fixture.results = {};
  fixture.manual = false;
  fixture.aborted = [];
  fixture.gates.clear();
  fixture.started = [];
  fixture.active = 0;
  fixture.peak = 0;
  fixture.navigate.mockReset();
  fixture.navigate.mockResolvedValue(undefined);
  fixture.openLink.mockClear();
}

function sizedContainer(width: number) {
  const container = document.createElement("div");
  container.style.cssText = `display:flex;flex-direction:column;width:${width}px;height:500px`;
  return container;
}

function Harness({ visible = true }: { visible?: boolean }) {
  return (
    <BrowserCompanionShell threadRef={threadRef} tabId="tab-1" visible={visible}>
      {(pageVisible) => (
        <div data-testid="page" data-visible={String(pageVisible)} className="min-h-0 flex-1">
          <BrowserCompanionToggle threadRef={threadRef} tabId="tab-1" />
        </div>
      )}
    </BrowserCompanionShell>
  );
}

const selectedTitle = () => document.querySelector("li[data-selected=true]")?.textContent ?? "";

it("shows three lines per ticket, and tells loading, failed and really-empty comments apart", async () => {
  reset();
  fixture.entries[env1] = [
    entry("DEMO-1", "有评论的票"),
    entry("DEMO-2", "没有评论的票"),
    entry("DEMO-3", "读取失败的票"),
  ];
  fixture.details = {
    "DEMO-1": commented("请看 [文档](https://docs.example.test) 里的 `步骤`"),
    "DEMO-2": { comments: [], commentsCursor: null },
  };
  await using screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });

  await expect.element(screen.getByText("alice")).toBeVisible();
  await expect.element(screen.getByText(/请看 文档 里的 步骤/)).toBeVisible();
  await expect.element(screen.getByText("DEMO-1 · 处理中 · Major")).toBeVisible();
  await expect.element(screen.getByText("No comments")).toBeVisible();
  await expect.element(screen.getByText("Could not load comment")).toBeVisible();

  fixture.details["DEMO-1"] = commented("刷新后的评论");
  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(screen.getByText(/刷新后的评论/)).toBeVisible();

  fixture.details["DEMO-3"] = commented("重试后读到", "carol");
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("carol")).toBeVisible();
});

it("restarts an interrupted read after the panel is closed and reopened", async () => {
  reset();
  fixture.manual = true;
  fixture.entries[env1] = [entry("DEMO-1", "票一")];
  fixture.details = { "DEMO-1": commented("重新读取成功") };
  const panel = <JiraFeedPanel threadRef={threadRef} tabId="tab-1" />;
  await using screen = await render(panel, { container: sizedContainer(400), router: false });
  await vi.waitFor(() => expect(fixture.gates.has("DEMO-1")).toBe(true));
  await screen.rerender(<div />);
  fixture.manual = false;
  fixture.gates.get("DEMO-1")?.();
  await vi.waitFor(() => expect(useJiraFeedStore.getState().reads).toEqual({}));
  await screen.rerender(panel);
  await expect.element(screen.getByText(/重新读取成功/)).toBeVisible();
});

it("reads at most three details at once", async () => {
  reset();
  fixture.manual = true;
  fixture.entries[env1] = ["1", "2", "3", "4", "5"].map((n) => entry(`DEMO-${n}`, `票 ${n}`));
  for (const n of ["1", "2", "3", "4", "5"]) fixture.details[`DEMO-${n}`] = commented(`评论 ${n}`);
  await using _screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });

  await vi.waitFor(() => expect(fixture.started).toHaveLength(3));
  expect(fixture.peak).toBe(3);
  fixture.gates.get("DEMO-1")?.();
  await vi.waitFor(() => expect(fixture.started).toHaveLength(4));
  for (const key of ["DEMO-2", "DEMO-3", "DEMO-4"]) {
    await vi.waitFor(() => expect(fixture.gates.has(key)).toBe(true));
    fixture.gates.get(key)?.();
  }
  await vi.waitFor(() => expect(fixture.started).toHaveLength(5));
  fixture.gates.get("DEMO-5")?.();
  expect(fixture.peak).toBeLessThanOrEqual(3);
});

it("opens the ticket in the same tab and keeps the list and its selection", async () => {
  reset();
  fixture.entries[env1] = [entry("DEMO-1", "票一"), entry("DEMO-2", "票二")];
  fixture.details = { "DEMO-1": commented("一"), "DEMO-2": commented("二") };
  useCompanionStore.getState().openTabWithTarget(tabKey, JIRA_TARGET, undefined);
  await using screen = await render(<Harness />, {
    container: sizedContainer(1000),
    router: false,
  });

  await screen.getByText("票二").click();
  await vi.waitFor(() =>
    expect(fixture.navigate).toHaveBeenCalledWith(
      previewRuntimeTabId(threadRef, null, "tab-1"),
      "https://jira.example.test/browse/DEMO-2",
    ),
  );
  expect(fixture.openLink).not.toHaveBeenCalled();
  expect(selectedTitle()).toContain("票二");
  expect(
    document.querySelector("[data-companion-layout]")?.getAttribute("data-companion-layout"),
  ).toBe("wide");
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
});

it("on a narrow panel hands back to the page after opening, and the list returns as it was left", async () => {
  reset();
  fixture.entries[env1] = Array.from({ length: 30 }, (_, i) => entry(`DEMO-${i}`, `票 ${i}`));
  useCompanionStore.getState().openTabWithTarget(tabKey, JIRA_TARGET, undefined);
  await using screen = await render(<Harness />, {
    container: sizedContainer(600),
    router: false,
  });
  await expect.element(screen.getByText("票 0", { exact: true })).toBeVisible();

  const scroller = document.querySelector("[data-testid=jira-feed] .overflow-y-auto")!;
  scroller.scrollTop = 400;
  await vi.waitFor(() => expect(jiraEnvironmentView(env1).scrollTop).toBeGreaterThan(300));
  await screen.getByText("票 12", { exact: true }).click();

  await vi.waitFor(() => expect(document.querySelector("[data-companion-sidebar]")).toBeNull());
  expect(document.querySelector("[data-testid=page]")?.getAttribute("data-visible")).toBe("true");
  const remembered = jiraEnvironmentView(env1).scrollTop;
  expect(remembered).toBeGreaterThan(100);

  await screen.getByRole("button", { name: "Open companion sidebar" }).click();
  await expect.element(screen.getByText("票 12", { exact: true })).toBeVisible();
  expect(selectedTitle()).toContain("票 12");
  await vi.waitFor(() =>
    expect(
      Math.abs(
        document.querySelector("[data-testid=jira-feed] .overflow-y-auto")!.scrollTop - remembered,
      ),
    ).toBeLessThan(2),
  );
});

it("drops the other environment's rows and reads when the environment changes", async () => {
  reset();
  fixture.entries[env1] = [entry("DEMO-1", "环境一的票")];
  fixture.entries[env2] = [entry("OTHER-1", "环境二的票")];
  fixture.details = { "DEMO-1": commented("一"), "OTHER-1": commented("二", "dave") };
  await using screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });
  await expect.element(screen.getByText("环境一的票")).toBeVisible();

  await screen.rerender(
    <JiraFeedPanel threadRef={{ ...threadRef, environmentId: env2 }} tabId="tab-1" />,
  );
  await expect.element(screen.getByText("环境二的票")).toBeVisible();
  await expect.element(screen.getByText("dave")).toBeVisible();
  expect(screen.container.textContent).not.toContain("环境一的票");
});

it("re-reads a ticket whose updatedAt moved on", async () => {
  reset();
  fixture.entries[env1] = [entry("DEMO-1", "票一")];
  fixture.details = { "DEMO-1": commented("旧评论内容") };
  await using screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });
  await expect.element(screen.getByText(/旧评论内容/)).toBeVisible();

  fixture.entries[env1] = [{ ...entry("DEMO-1", "票一"), updatedAt: "2026-01-03T00:00:00.000Z" }];
  fixture.details = { "DEMO-1": commented("新评论内容") };
  await screen.rerender(<JiraFeedPanel threadRef={{ ...threadRef }} tabId="tab-1" />);
  await expect.element(screen.getByText(/新评论内容/)).toBeVisible();
});

function RailHarness(props: {
  readonly withTab: boolean;
  readonly open: () => void;
  readonly owner?: typeof threadRef;
}) {
  const surfaces = props.withTab
    ? [{ id: "browser:tab-1", kind: "preview", resourceId: "tab-1" } as const]
    : [];
  const jira = useJiraRail({
    owner: props.owner ?? threadRef,
    panel: { isOpen: true, activeSurfaceId: surfaces[0]?.id ?? null, surfaces: [...surfaces] },
    onActivate: () => {},
    browser: { available: true, open: props.open },
  });
  return (
    <button type="button" data-showing={String(jira.showing)} onClick={jira.click}>
      Jira 入口
    </button>
  );
}

it("rail button opens the Jira sidebar beside the browser tab, toggles it off, and asks for a tab when there is none", async () => {
  reset();
  const open = vi.fn();
  await using screen = await render(<RailHarness withTab open={open} />, { router: false });
  await screen.getByRole("button", { name: "Jira 入口" }).click();
  expect(useCompanionStore.getState().tabs[tabKey]).toMatchObject({
    open: true,
    selectedTarget: JIRA_TARGET,
  });
  await expect
    .element(screen.getByRole("button", { name: "Jira 入口" }))
    .toHaveAttribute("data-showing", "true");
  await screen.getByRole("button", { name: "Jira 入口" }).click();
  expect(useCompanionStore.getState().tabs[tabKey]?.open).toBe(false);
  expect(open).not.toHaveBeenCalled();

  await screen.rerender(<RailHarness withTab={false} open={open} />);
  await screen.getByRole("button", { name: "Jira 入口" }).click();
  expect(open).toHaveBeenCalledTimes(1);
  expect(Object.values(useCompanionStore.getState().pendingByThread)).toEqual([JIRA_TARGET]);
});

it("opens a requested Jira sidebar once the browser tab exists", async () => {
  reset();
  useCompanionStore.getState().requestOpen("env-1:t-1", JIRA_TARGET);
  await using screen = await render(<Harness visible={false} />, {
    container: sizedContainer(1000),
    router: false,
  });
  expect(Object.values(useCompanionStore.getState().pendingByThread)).toEqual([JIRA_TARGET]);
  await screen.rerender(<Harness />);
  await vi.waitFor(() =>
    expect(useCompanionStore.getState().tabs[tabKey]).toMatchObject({
      open: true,
      selectedTarget: JIRA_TARGET,
    }),
  );
  expect(useCompanionStore.getState().pendingByThread).toEqual({});
});

it("keeps the pinned browser's thread as the owner of the rail's Jira sidebar", async () => {
  reset();
  const owner = { ...threadRef, threadId: ThreadId.make("t-2") };
  const ownerTabKey = companionTabKey(owner, "tab-1");
  await using screen = await render(<RailHarness withTab open={() => {}} owner={owner} />, {
    router: false,
  });
  await screen.getByRole("button", { name: "Jira 入口" }).click();
  expect(useCompanionStore.getState().tabs[ownerTabKey]).toMatchObject({ open: true });
  expect(useCompanionStore.getState().tabs[tabKey]).toBeUndefined();
  await expect
    .element(screen.getByRole("button", { name: "Jira 入口" }))
    .toHaveAttribute("data-showing", "true");
});

it.each([600, 1000])(
  "matches the actual visibility of a remembered Jira sidebar at %i px",
  async (width) => {
    reset();
    useCompanionStore.getState().addRule({
      id: "rule-1",
      title: "页面",
      urlPattern: "pages.example.test/*",
      target: JIRA_TARGET,
      autoOpen: true,
    });
    await using screen = await render(
      <>
        <RailHarness withTab open={() => {}} />
        <Harness />
      </>,
      { router: false, container: sizedContainer(width) },
    );
    const button = screen.getByRole("button", { name: "Jira 入口" });
    if (width === 600) {
      await expect.element(button).toHaveAttribute("data-showing", "false");
      await button.click();
    }
    await expect.element(screen.getByTestId("jira-feed")).toBeVisible();
    await expect.element(button).toHaveAttribute("data-showing", "true");
    await button.click();
    await expect.element(button).toHaveAttribute("data-showing", "false");
    expect(screen.container.querySelector("[data-testid=jira-feed]")).toBeNull();
  },
);

it("forgets a sidebar request when no browser tab ever appeared", async () => {
  reset();
  await using screen = await render(<RailHarness withTab={false} open={() => {}} />, {
    router: false,
  });
  using _timers = fakeTimers({ shouldAdvanceTime: true });
  await screen.getByRole("button", { name: "Jira 入口" }).click();
  expect(useCompanionStore.getState().pendingByThread).not.toEqual({});
  await act(() => vi.advanceTimersByTime(5_000));
  await screen.getByRole("button", { name: "Jira 入口" }).click();
  await act(() => vi.advanceTimersByTime(5_000));
  expect(useCompanionStore.getState().pendingByThread).not.toEqual({});
  await act(() => vi.advanceTimersByTime(5_000));
  expect(useCompanionStore.getState().pendingByThread).toEqual({});
});

it("does not let a stuck environment hold the read slots of the next one", async () => {
  reset();
  fixture.manual = true;
  fixture.entries[env1] = ["1", "2", "3"].map((n) => entry(`DEMO-${n}`, `票 ${n}`));
  fixture.entries[env2] = [entry("OTHER-1", "环境二的票")];
  await using screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });
  await vi.waitFor(() => expect(fixture.started).toHaveLength(3));

  await screen.rerender(
    <JiraFeedPanel threadRef={{ ...threadRef, environmentId: env2 }} tabId="tab-1" />,
  );
  await vi.waitFor(() => expect(fixture.started).toContain("OTHER-1"));
  expect(fixture.aborted.toSorted()).toEqual(["DEMO-1", "DEMO-2", "DEMO-3"]);
});

it("keeps in-flight reads running when the rows are rebuilt by a re-render", async () => {
  reset();
  fixture.manual = true;
  fixture.entries[env1] = [entry("DEMO-1", "票一")];
  const panel = <JiraFeedPanel threadRef={threadRef} tabId="tab-1" />;
  await using screen = await render(panel, { container: sizedContainer(400), router: false });
  await vi.waitFor(() => expect(fixture.started).toEqual(["DEMO-1"]));
  await screen.rerender(<JiraFeedPanel threadRef={{ ...threadRef }} tabId="tab-1" />);
  await screen.rerender(panel);
  expect(fixture.started).toEqual(["DEMO-1"]);
  expect(fixture.aborted).toEqual([]);
});

const failedProject = {
  projectId: "project-1",
  projectTitle: "Demo",
  message: "Jira 返回 401，请重新登录",
};

it("tells an unreadable Jira apart from having no tickets, and retries", async () => {
  reset();
  fixture.results[env1] = {
    entries: [],
    errors: [failedProject],
    trackers: [fixture.jiraTracker],
    scopes: [{ projectId: "project-1", tracker: "jira", scope: "DEMO" }],
  };
  await using screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });
  await expect.element(screen.getByText("Could not load Jira")).toBeVisible();
  await expect.element(screen.getByText("Jira 返回 401，请重新登录")).toBeVisible();
  expect(screen.container.textContent).not.toContain("No open issues assigned to you");

  fixture.results[env1] = undefined;
  fixture.entries[env1] = [entry("DEMO-1", "恢复后的票")];
  await screen.getByRole("button", { name: "Retry" }).click();
  await screen.rerender(<JiraFeedPanel threadRef={{ ...threadRef }} tabId="tab-1" />);
  await expect.element(screen.getByText("恢复后的票")).toBeVisible();
});

it("says so when Jira is not configured, or no project uses Jira", async () => {
  reset();
  fixture.results[env1] = {
    entries: [],
    errors: [],
    trackers: [{ ...fixture.jiraTracker, configured: false, detail: "未找到 Jira 登录信息" }],
    scopes: [{ projectId: "project-1", tracker: "jira", scope: "DEMO" }],
  };
  await using screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });
  await expect.element(screen.getByText("Jira is unconfigured or unavailable")).toBeVisible();
  await expect.element(screen.getByText("未找到 Jira 登录信息")).toBeVisible();

  fixture.results[env1] = { entries: [], errors: [], trackers: [], scopes: [] };
  await screen.rerender(<JiraFeedPanel threadRef={{ ...threadRef }} tabId="tab-1" />);
  await expect
    .element(screen.getByText("No projects in this environment link to Jira."))
    .toBeVisible();
});

it("does not blame Jira for another tracker's failure, and names Jira's own partial failures", async () => {
  reset();
  fixture.entries[env1] = [entry("DEMO-1", "票一")];
  fixture.details = { "DEMO-1": commented("一") };
  fixture.results[env1] = {
    entries: fixture.entries[env1],
    errors: [{ projectId: "project-2", projectTitle: "Other", message: "GitHub 限流" }],
    trackers: [fixture.jiraTracker],
    scopes: [
      { projectId: "project-1", tracker: "jira", scope: "DEMO" },
      { projectId: "project-2", tracker: "github", scope: "owner/repo" },
    ],
  };
  await using screen = await render(<JiraFeedPanel threadRef={threadRef} tabId="tab-1" />, {
    container: sizedContainer(400),
    router: false,
  });
  await expect.element(screen.getByText("票一")).toBeVisible();
  expect(screen.container.textContent).not.toContain("The list may be incomplete");

  fixture.results[env1] = {
    ...(fixture.results[env1] as object),
    errors: [{ ...failedProject, projectId: "project-3", message: "另一个 Jira 项目超时" }],
    scopes: [
      { projectId: "project-1", tracker: "jira", scope: "DEMO" },
      { projectId: "project-3", tracker: "jira", scope: "OTHER" },
    ],
  };
  await screen.rerender(<JiraFeedPanel threadRef={{ ...threadRef }} tabId="tab-1" />);
  await expect.element(screen.getByText(/另一个 Jira 项目超时/)).toBeVisible();
});

it("keeps the list and says so when the page cannot be opened", async () => {
  reset();
  fixture.entries[env1] = [entry("DEMO-1", "票一")];
  fixture.details = { "DEMO-1": commented("一") };
  fixture.navigate.mockRejectedValueOnce(new Error("tab gone"));
  const onShowPage = vi.fn();
  await using screen = await render(
    <JiraFeedPanel threadRef={threadRef} tabId="tab-1" onShowPage={onShowPage} />,
    { container: sizedContainer(400), router: false },
  );
  await screen.getByText("票一").click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not open DEMO-1. Click again to retry.");
  expect(onShowPage).not.toHaveBeenCalled();
  expect(selectedTitle()).toContain("票一");

  await screen.getByText("票一").click();
  await vi.waitFor(() => expect(onShowPage).toHaveBeenCalledTimes(1));
  expect(screen.container.querySelector("[role=alert]")).toBeNull();
});
