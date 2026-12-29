// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedProjectRef, type ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatQuoteForProvider, isQuoteComment } from "@t3tools/shared/composerQuote";
import { GTProvider } from "gt-react";
import { useRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { PreviewMoreMenu } from "~/browser/companion/MoreMenu.cn";
import { CompanionPageContext } from "~/browser/companion/companionPageContext.cn";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { WebQuoteCard } from "~/components/WebQuoteCard.cn";
import { ToastProvider } from "~/components/ui/toast";
import { useRightPanelStore } from "~/rightPanelStore";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import "~/index.css";
import quoteTranslations from "~/i18n/translations-cn/zh.json";
import { render } from "../../../test/render";
import { QuoteTargetDialog } from "./QuoteTargetDialog.cn";
import { buildPageQuoteScript } from "./extractors/registry.cn";
import type { QuoteTargetProjectInput, QuoteTargetShellInput } from "./quoteDelivery.cn";

const ENV_ID = EnvironmentId.make("env-browser-quote");
const PROJ_1 = ProjectId.make("proj-1");
const PROJ_2 = ProjectId.make("proj-2");
const CURRENT_THREAD_ID = ThreadId.make("thread-current");
const ACTIVE_THREAD_1 = ThreadId.make("thread-active-1");
const ACTIVE_THREAD_2 = ThreadId.make("thread-active-2");
const SETTLED_THREAD = ThreadId.make("thread-settled-1");
const SNOOZED_THREAD = ThreadId.make("thread-snoozed-1");

const CURRENT_THREAD_REF: ScopedThreadRef = scopeThreadRef(ENV_ID, CURRENT_THREAD_ID);

const mocks = vi.hoisted(() => ({
  tabIdle: false,
  tabUrl: "https://x.com/alice/status/555666",
  tabTitle: "Alice on X" as string | null,
  executeJavaScript: vi.fn<(code: string, userGesture?: boolean) => Promise<unknown>>(),
  shells: [] as QuoteTargetShellInput[],
  projects: [] as Array<QuoteTargetProjectInput & { readonly archivedAt: string | null }>,
  createdDraftCounter: 0,
}));

vi.mock(import("~/browser/bookmarks/bookmarksClient.cn"), async (original) => ({
  ...(await original()),
  fetchBrowserBookmarks: async () => ({
    ok: true,
    payload: { version: 1, items: [], degraded: false },
  }),
  saveBrowserBookmarks: async (_env, items) => ({
    ok: true,
    payload: { version: 1, items: [...items], degraded: false },
  }),
}));

vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    serverEpoch: null,
    desktopByTabId: {},
    sessions: {
      "tab-1": {
        tabId: "tab-1",
        runtime: "desktop",
        navStatus: mocks.tabIdle
          ? { _tag: "Idle" }
          : { _tag: "Success", url: mocks.tabUrl, title: mocks.tabTitle },
      },
    },
  })) as never,
}));

vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useVisibleThreadShells: (() => mocks.shells) as never,
  useProjects: (() => mocks.projects) as never,
  useThreadShell: ((ref: ScopedThreadRef | null) =>
    ref
      ? (mocks.shells.find(
          (shell) => shell.environmentId === ref.environmentId && shell.id === ref.threadId,
        ) ?? null)
      : null) as never,
  useProject: (() => mocks.projects[0] ?? null) as never,
}));

vi.mock(import("~/hooks/useHandleNewThread"), async (original) => {
  const orig = await original();
  return {
    ...orig,
    useHandleNewThread: (() => {
      const router = useRouter();
      return {
        activeDraftThread: null,
        activeThread: null,
        defaultProjectRef: scopeProjectRef(ENV_ID, PROJ_1),
        defaultProjectFallbackReady: true,
        routeDraftId: null,
        routeThreadRef: CURRENT_THREAD_REF,
        handleNewThread: async (
          projectRef: ScopedProjectRef,
          options?: { onDraftReady?: (draft: { draftId: DraftId; threadId: ThreadId }) => void },
        ) => {
          mocks.createdDraftCounter += 1;
          const draftId = DraftId.make(`draft-quote-${mocks.createdDraftCounter}`);
          const threadId = ThreadId.make(`thread-new-draft-${mocks.createdDraftCounter}`);
          useComposerDraftStore
            .getState()
            .setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), projectRef, draftId, {
              threadId,
            });
          options?.onDraftReady?.({ draftId, threadId });
          await router.navigate({ to: "/draft/$draftId", params: { draftId } });
          return { draftId, threadId };
        },
      };
    }) as never,
  };
});

vi.mock(import("~/components/preview/PreviewMoreMenu"), () => ({
  PreviewMoreMenu: () => <button type="button" aria-label="More options" />,
}));

function makeShell(
  id: ThreadId,
  title: string,
  options?: {
    readonly projectId?: ProjectId;
    readonly settledOverride?: "settled" | "active" | null;
    readonly snoozedUntil?: string | null;
    readonly updatedAt?: string;
  },
): QuoteTargetShellInput {
  return {
    environmentId: ENV_ID,
    id,
    projectId: options?.projectId ?? PROJ_1,
    title,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
      sideChat: false,
      workflowStep: false,
    },
    archivedAt: null,
    deletedAt: null,
    settledOverride: options?.settledOverride ?? null,
    settledAt: null,
    snoozedUntil: options?.snoozedUntil ?? null,
    snoozedAt: null,
    pinnedAt: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: options?.updatedAt ?? "2026-12-07T01:00:00.000Z",
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    interactionMode: "default",
    latestRun: null,
    runtime: null,
    pendingBackgroundTasks: [],
    lastVisitedAt: null,
  };
}

function mountStubWebview(runtimeTabId: string): Disposable {
  const el = document.createElement("webview");
  el.setAttribute("data-preview-tab", runtimeTabId);
  el.setAttribute("data-preview-server-tab", "tab-1");
  (el as unknown as { executeJavaScript: typeof mocks.executeJavaScript }).executeJavaScript =
    mocks.executeJavaScript;
  document.body.appendChild(el);
  return {
    [Symbol.dispose]: () => el.remove(),
  };
}

function resetFixture() {
  vi.clearAllMocks();
  mocks.tabIdle = false;
  mocks.tabUrl = "https://x.com/alice/status/555666";
  mocks.tabTitle = "Alice on X";
  mocks.createdDraftCounter = 0;
  mocks.projects = [
    { environmentId: ENV_ID, id: PROJ_1, title: "Universe", archivedAt: null },
    { environmentId: ENV_ID, id: PROJ_2, title: "Docs Hub", archivedAt: null },
  ];
  mocks.shells = [
    makeShell(CURRENT_THREAD_ID, "Current Browser Thread", {
      updatedAt: "2026-12-07T02:00:00.000Z",
    }),
    makeShell(ACTIVE_THREAD_1, "Active Alpha Thread", {
      projectId: PROJ_1,
      updatedAt: "2026-12-07T01:50:00.000Z",
    }),
    makeShell(ACTIVE_THREAD_2, "Active Docs Review", {
      projectId: PROJ_2,
      updatedAt: "2026-12-07T01:40:00.000Z",
    }),
    makeShell(SETTLED_THREAD, "Settled Legacy Thread", {
      settledOverride: "settled",
      updatedAt: "2026-12-07T01:55:00.000Z",
    }),
    makeShell(SNOOZED_THREAD, "Snoozed Followup", {
      snoozedUntil: "2099-01-01T00:00:00.000Z",
      updatedAt: "2026-12-07T01:58:00.000Z",
    }),
  ];
  mocks.executeJavaScript.mockResolvedValue({
    kind: "x-post",
    title: "Alice (@alice): Chromium test tweet",
    url: "https://x.com/alice/status/555666",
    text: "Chromium test tweet body",
    source: "X",
  });
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
}

function renderMoreMenu() {
  return render(
    <ToastProvider timeout={0}>
      <CompanionPageContext value={{ threadRef: CURRENT_THREAD_REF, tabId: "tab-1", open: false }}>
        <PreviewMoreMenu
          enabled
          actions={{
            hardReload: () => {},
            setColorScheme: () => {},
            zoomIn: () => {},
            zoomOut: () => {},
            resetZoom: () => {},
            clearCookies: () => {},
            clearCache: () => {},
          }}
          profileLabel="Default"
          findShortcutLabel={null}
          zoomFactor={1}
          colorScheme="system"
          deviceToolbarVisible={false}
          onToggleDeviceToolbar={() => {}}
          nativePictureInPicture={false}
        />
      </CompanionPageContext>
    </ToastProvider>,
  );
}

describe("Browser quote UI & Chromium extractor", () => {
  it("runs serialized buildPageQuoteScript inside a real browser iframe with selection and article DOM", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    try {
      const iframeDoc = iframe.contentDocument!;
      iframeDoc.open();
      iframeDoc.write(`<!doctype html><html><head><title>Real Browser Article</title></head><body>
        <nav><a href="/nav">Top Nav</a></nav>
        <main><article><h1>Heading One</h1><p>First paragraph in real DOM.</p><p id="sel">Pick this text</p></article></main>
      </body></html>`);
      iframeDoc.close();

      const script = buildPageQuoteScript();
      const iframeWin = iframe.contentWindow! as unknown as {
        eval: (code: string) => unknown;
        getSelection: () => Selection | null;
      };

      const articleResult = iframeWin.eval(script) as Record<string, unknown>;
      expect(articleResult.kind).toBe("article");
      expect(articleResult.title).toBe("Real Browser Article");
      expect(String(articleResult.text)).toContain("# Heading One");
      expect(String(articleResult.text)).not.toContain("Top Nav");

      // 在真实浏览器选区下优先返回网页选区
      const selNode = iframeDoc.getElementById("sel")!.firstChild!;
      const range = iframeDoc.createRange();
      range.selectNodeContents(selNode);
      const sel = iframeWin.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);

      const selectionResult = iframeWin.eval(script) as Record<string, unknown>;
      expect(selectionResult).toMatchObject({
        kind: "selection",
        source: "网页选区",
        text: "Pick this text",
      });
    } finally {
      iframe.remove();
    }
  });

  it("disables quote button on idle tab and quotes current page into current thread draft without sending", async () => {
    resetFixture();
    mocks.tabIdle = true;
    await using screen = await renderMoreMenu();

    await expect
      .element(page.getByRole("button", { name: "Open a page to use AI" }))
      .toBeDisabled();

    mocks.tabIdle = false;
    const runtimeTabId = previewRuntimeTabId(CURRENT_THREAD_REF, null, "tab-1");
    using _webview = mountStubWebview(runtimeTabId);

    await screen.rerender(
      <ToastProvider timeout={0}>
        <CompanionPageContext
          value={{ threadRef: CURRENT_THREAD_REF, tabId: "tab-1", open: false }}
        >
          <PreviewMoreMenu
            enabled
            actions={{
              hardReload: () => {},
              setColorScheme: () => {},
              zoomIn: () => {},
              zoomOut: () => {},
              resetZoom: () => {},
              clearCookies: () => {},
              clearCache: () => {},
            }}
            profileLabel="Default"
            findShortcutLabel={null}
            zoomFactor={1}
            colorScheme="system"
            deviceToolbarVisible={false}
            onToggleDeviceToolbar={() => {}}
            nativePictureInPicture={false}
          />
        </CompanionPageContext>
      </ToastProvider>,
    );

    await userEvent.click(page.getByRole("button", { name: "AI: share page with a thread" }));
    await userEvent.click(page.getByText("Quote in this thread"));

    await expect.element(page.getByText("Quoted in this thread (X post)")).toBeVisible();
    expect(mocks.executeJavaScript).toHaveBeenCalledTimes(1);

    const draft = useComposerDraftStore.getState().getComposerDraft(CURRENT_THREAD_REF);
    expect(draft?.reviewComments).toHaveLength(1);
    expect(isQuoteComment(draft!.reviewComments[0]!)).toBe(true);
    expect(draft?.reviewComments[0]?.diff).toBe("Chromium test tweet body");
  });

  it("opens target dialog, collapses settled/snoozed by default, filters by search, delivers to other thread and new draft", async () => {
    resetFixture();
    const runtimeTabId = previewRuntimeTabId(CURRENT_THREAD_REF, null, "tab-1");
    using _webview = mountStubWebview(runtimeTabId);
    await using screen = await renderMoreMenu();

    // 1. 打开跨线程投递弹窗
    await userEvent.click(page.getByRole("button", { name: "AI: share page with a thread" }));
    await userEvent.click(page.getByText("Send to another thread…"));

    await expect
      .element(page.getByRole("heading", { name: "Send web quote to a thread" }))
      .toBeVisible();
    await expect.element(page.getByText("Chromium test tweet body")).toBeVisible();

    // 默认折叠已处理/稍后处理
    await expect.element(page.getByText("Settled Legacy Thread")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: /Handled \/ Later \(2\)/ }));
    await expect.element(page.getByText("Settled Legacy Thread")).toBeVisible();
    await expect.element(page.getByText("Snoozed Followup")).toBeVisible();

    // 搜索过滤（按项目名）
    await userEvent.fill(page.getByLabelText("Search target threads"), "Docs Hub");
    await expect.element(page.getByText("Active Docs Review")).toBeVisible();
    expect(page.getByText("Active Alpha Thread").elements()).toHaveLength(0);

    // 取消勾选「投递后切到目标会话」，投递后保留在当前页并显示「前往该会话」按钮
    await userEvent.click(
      page.getByRole("checkbox", { name: "Switch to target thread after sending" }),
    );
    await userEvent.click(page.getByText("Active Docs Review"));

    const otherRef = scopeThreadRef(ENV_ID, ACTIVE_THREAD_2);
    const otherDraft = useComposerDraftStore.getState().getComposerDraft(otherRef);
    expect(otherDraft?.reviewComments).toHaveLength(1);
    expect(isQuoteComment(otherDraft!.reviewComments[0]!)).toBe(true);
    expect(screen.router?.state.location.pathname).toBe("/");

    await expect.element(page.getByRole("button", { name: "Go to thread" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Go to thread" }));
    expect(screen.router?.state.location.pathname).toBe(`/${ENV_ID}/${ACTIVE_THREAD_2}`);

    // 2. 默认勾选「投递后切到目标会话」时，选中已有会话后立即跳转并弹出成功提示
    await userEvent.click(page.getByRole("button", { name: "AI: share page with a thread" }));
    await userEvent.click(page.getByText("Send to another thread…"));
    await expect
      .element(page.getByRole("checkbox", { name: "Switch to target thread after sending" }))
      .toBeChecked();
    await userEvent.click(page.getByText("Active Alpha Thread"));
    await expect.element(page.getByText("Quoted and switched to the target thread")).toBeVisible();
    expect(screen.router?.state.location.pathname).toBe(`/${ENV_ID}/${ACTIVE_THREAD_1}`);
    const alphaDraft = useComposerDraftStore
      .getState()
      .getComposerDraft(scopeThreadRef(ENV_ID, ACTIVE_THREAD_1));
    expect(alphaDraft?.reviewComments).toHaveLength(1);
    expect(isQuoteComment(alphaDraft!.reviewComments[0]!)).toBe(true);

    // 3. 再打开一次弹窗，点击「新建会话」写入草稿并跳转到新草稿页
    await userEvent.click(page.getByRole("button", { name: "AI: share page with a thread" }));
    await userEvent.click(page.getByText("Send to another thread…"));
    await userEvent.click(page.getByRole("button", { name: "New thread" }));

    await expect.element(page.getByText("Quoted in a new thread draft")).toBeVisible();
    expect(screen.router?.state.location.pathname).toBe("/draft/draft-quote-1");
    const newDraft = useComposerDraftStore
      .getState()
      .getComposerDraft(DraftId.make("draft-quote-1"));
    expect(newDraft?.reviewComments).toHaveLength(1);
    expect(isQuoteComment(newDraft!.reviewComments[0]!)).toBe(true);
    expect(newDraft?.reviewComments[0]?.filePath).toBe("https://x.com/alice/status/555666");
  });
  it("rechecks a saved quote at the final target action before writing any draft", async () => {
    resetFixture();
    const quote = {
      kind: "selection",
      title: "Saved source",
      url: "https://example.invalid/excerpt",
      text: "Original excerpt",
      source: "网页选区",
      fallback: false,
      partial: false,
      translated: false,
      truncated: false,
    } as const;
    const refreshQuote = vi.fn(async () => quote);
    refreshQuote.mockRejectedValueOnce(new Error("Excerpt access revoked"));
    const onClose = vi.fn();
    await using screen = await render(
      <ToastProvider timeout={0}>
        <QuoteTargetDialog
          quote={quote}
          currentThreadRef={CURRENT_THREAD_REF}
          onClose={onClose}
          refreshQuote={refreshQuote}
        />
      </ToastProvider>,
      { locale: "en" },
    );

    await page.getByRole("button", { name: "New thread" }).click();
    await expect.element(page.getByText("Excerpt access revoked")).toBeVisible();
    expect(mocks.createdDraftCounter).toBe(0);
    expect(
      useComposerDraftStore.getState().getComposerDraft(DraftId.make("draft-quote-1")),
    ).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "New thread" }).click();
    await expect.element(page.getByText("Quoted in a new thread draft")).toBeVisible();
    expect(refreshQuote).toHaveBeenCalledTimes(2);
    expect(screen.router?.state.location.pathname).toBe("/draft/draft-quote-1");
    const draft = useComposerDraftStore.getState().getComposerDraft(DraftId.make("draft-quote-1"));
    expect(draft?.reviewComments).toHaveLength(1);
    expect(draft?.reviewComments[0]?.diff).toBe(quote.text);
    expect(draft?.reviewComments[0]?.filePath).toBe(quote.url);
  });

  it("AI presets quote the page, append the ask after typed text, and restore chat beside the page", async () => {
    resetFixture();
    const runtimeTabId = previewRuntimeTabId(CURRENT_THREAD_REF, null, "tab-1");
    using _webview = mountStubWebview(runtimeTabId);
    useRightPanelStore.getState().openBrowser(CURRENT_THREAD_REF, "tab-1");
    useRightPanelStore.getState().setMaximized(CURRENT_THREAD_REF, true);
    useComposerDraftStore.getState().setPrompt(CURRENT_THREAD_REF, "我自己写的话");
    await using _screen = await renderMoreMenu();

    await userEvent.click(page.getByRole("button", { name: "AI: share page with a thread" }));
    await userEvent.click(page.getByText("Summarize page"));

    await expect
      .element(page.getByText("Added “Summarize page” to the draft. Review before sending."))
      .toBeVisible();
    const draft = useComposerDraftStore.getState().getComposerDraft(CURRENT_THREAD_REF);
    expect(draft?.reviewComments).toHaveLength(1);
    expect(isQuoteComment(draft!.reviewComments[0]!)).toBe(true);
    // Typed text stays first, the quote's inline chip follows, and the preset ask comes last.
    expect(draft?.prompt).toMatch(
      /^我自己写的话 \[Alice \(@alice\): Chromium test tweet\]\(t3-context:\/\/[^)]+\)\n\n请用中文总结/,
    );
    const panel = useRightPanelStore.getState().byThreadKey;
    expect(Object.values(panel).some((state) => state.maximized === true)).toBe(false);

    // 解释选区 needs a selection; a whole-post extract is refused, not silently swapped in.
    await userEvent.click(page.getByRole("button", { name: "AI: share page with a thread" }));
    await userEvent.click(page.getByText("Explain selection"));
    await expect
      .element(page.getByText("Select the text to explain on the page first"))
      .toBeVisible();
    expect(
      useComposerDraftStore.getState().getComposerDraft(CURRENT_THREAD_REF)?.reviewComments,
    ).toHaveLength(1);
  });
});

describe("stored web quote source", () => {
  it.each([
    ["en", "Web selection"],
    ["zh", "网页选区"],
  ])(
    "displays the source in %s and preserves the source sent to the model",
    async (locale, expected) => {
      const comment = {
        sectionTitle: "Page",
        filePath: "https://example.com/page",
        rangeLabel: "网页选区",
        diff: "Quote",
      };
      await using screen = await render(
        <GTProvider
          locale={locale}
          translations={
            locale === "zh"
              ? { zh: { "23590c6c37c84e0c": quoteTranslations["23590c6c37c84e0c"] } }
              : {}
          }
        >
          <WebQuoteCard comment={comment} />
          <WebQuoteCard comment={{ ...comment, rangeLabel: "网页提供的来源" }} />
        </GTProvider>,
        { locale: false },
      );
      await expect.element(screen.getByText(expected, { exact: true })).toBeVisible();
      await expect.element(screen.getByText("网页提供的来源", { exact: true })).toBeVisible();
      expect(formatQuoteForProvider(comment)).toContain("source: 网页选区");
    },
  );
});
