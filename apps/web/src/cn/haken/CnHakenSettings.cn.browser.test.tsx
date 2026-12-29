import type {
  DesktopHakenBridge,
  HakenMeetingDetailResult,
  HakenMeetingListResult,
  HakenOpenNativeResult,
  HakenTranslateResult,
} from "@t3tools/contracts/hakenDesktop.cn";
import { RegistryContext } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopedProjectKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { WebQuoteCard } from "~/components/WebQuoteCard.cn";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  readPendingWorkspaceDefault,
  trackPendingWorkspaceDefault,
} from "~/lib/draftWorkspaceDefaults";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentProjects } from "~/state/projects";
import { environmentSession } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { act, render } from "../../../test/render";
import { HakenSettingsPanel } from "./CnHakenSettings.cn";
import { HakenMeetingsSurface } from "./HakenMeetingsPage.cn";
import {
  paragraphMark,
  parseMeetingQuotePath,
  quoteSourceToken,
  type MeetingQuoteSource,
} from "./meetingQuote.logic";

function MeetingsFixture(props: {
  readonly bridge: DesktopHakenBridge;
  readonly host?: string;
  readonly source?: MeetingQuoteSource;
}) {
  return (
    <HakenMeetingsSurface
      bridge={props.bridge}
      host={props.host ?? null}
      sourceToken={props.source ? quoteSourceToken(props.source) : undefined}
    />
  );
}

describe("CnHakenSettings", () => {
  it("clears previously loaded meeting summaries and body when read_denied happens", async () => {
    let denyDetail = false;
    const bridge: DesktopHakenBridge = {
      listMeetings: async (): Promise<HakenMeetingListResult> => ({
        ok: true,
        items: [
          {
            id: "m-1",
            kind: "transcript",
            instance: "app",
            title: "Sensitive planning",
            startedAt: "2026-12-28T02:00:00Z",
            endedAt: "2026-12-28T02:30:00Z",
            link: null,
            excerpt: "Private excerpt",
          },
        ],
        limit: 20,
        offset: 0,
        hasMore: false,
      }),
      getMeeting: async (): Promise<HakenMeetingDetailResult> =>
        denyDetail
          ? { ok: false, code: "read_denied", message: "off" }
          : {
              ok: true,
              meeting: {
                id: "m-1",
                kind: "transcript",
                instance: "app",
                title: "Sensitive planning",
                startedAt: "2026-12-28T02:00:00Z",
                endedAt: "2026-12-28T02:30:00Z",
                link: null,
                body: "Secret body line",
                noteSections: [],
                hasUnparsedStructured: false,
              },
            },
      getMeetingStatus: async () => ({ ok: true, active: false }),
      translate: async (): Promise<HakenTranslateResult> => ({
        ok: false,
        code: "study_no_result",
        message: "none",
      }),
      openNative: async (): Promise<HakenOpenNativeResult> => ({
        ok: false,
        code: "open_failed",
        message: "failed",
      }),
    };

    await using screen = await render(<MeetingsFixture bridge={bridge} />);
    await userEvent.click(screen.getByRole("button", { name: "Load meetings" }));
    await expect.element(screen.getByText("Sensitive planning")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Sensitive planning/ }));
    await expect.element(screen.getByText("Secret body line")).toBeVisible();
    denyDetail = true;
    await userEvent.click(screen.getByRole("button", { name: /Sensitive planning/ }));
    await expect.element(screen.getByText("Meeting access is off")).toBeVisible();
    await expect.element(screen.getByText("Private excerpt")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Secret body line")).not.toBeInTheDocument();
  });

  it("translates zh_to_en, clears stale output when input changes, and shows tray fallback on open failure", async () => {
    const bridge: DesktopHakenBridge = {
      listMeetings: async () => ({ ok: true, items: [], limit: 20, offset: 0, hasMore: false }),
      getMeeting: async () => ({ ok: false, code: "not_found", message: "missing" }),
      getMeetingStatus: async () => ({ ok: true, active: true }),
      translate: async (input) =>
        input.direction === "zh_to_en"
          ? {
              ok: true,
              result: {
                direction: "zh_to_en",
                options: [{ tone: "casual", text: "Let's ship it today.", noteZh: "自然口语" }],
                expressions: [],
                provider: "local",
              },
            }
          : {
              ok: true,
              result: {
                direction: "en_to_zh",
                kind: "word",
                text: input.text,
                translation: "短暂的",
                translationProvider: "local",
                headword: "ephemeral",
                dictionaryExcerpt: null,
                phonetics: [{ accent: "us", ipa: "/ɪˈfɛmərəl/", composed: false }],
                senses: [{ pos: "adj.", glossZh: "短暂的", glossEn: null }],
                unavailableCodes: [],
              },
            },
      openNative: async () => ({ ok: false, code: "open_failed", message: "nope" }),
    };

    await using screen = await render(<HakenSettingsPanel bridge={bridge} />);
    await expect
      .element(screen.getByRole("link", { name: "Open meetings" }))
      .toHaveAttribute("href", "/meetings");
    await userEvent.click(screen.getByRole("tab", { name: "Translation" }));

    const input = screen.getByLabelText("Text to translate");
    await userEvent.fill(input, "我们今天发版吧");
    await userEvent.click(screen.getByRole("button", { name: "Translate" }));
    await expect.element(screen.getByText("Let's ship it today.")).toBeVisible();
    await expect.element(screen.getByText("自然口语")).toBeVisible();

    let copied = "";
    const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    try {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied = text;
          },
        },
      });
      await userEvent.click(screen.getByRole("button", { name: "Copy" }).first());
      expect(copied).toBe("Let's ship it today.");
    } finally {
      if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    await userEvent.fill(input, "改了输入");
    await expect.element(screen.getByText("Let's ship it today.")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "English → Chinese" }));
    await userEvent.fill(input, "ephemeral");
    await userEvent.click(screen.getByRole("button", { name: "Translate" }));
    await expect.element(screen.getByText("US /ɪˈfɛmərəl/")).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: "Recording & tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Open" }).first());
    await expect.element(screen.getByText("Could not open the requested page.")).toBeVisible();
    await expect
      .element(screen.getByText("Open the page from T3 in the Mac menu bar instead."))
      .toBeVisible();
  });

  it("renders full summary.schema.json meeting note with localized headings, owners, timestamps, terms, and partial warning", async () => {
    const bridge: DesktopHakenBridge = {
      listMeetings: async (): Promise<HakenMeetingListResult> => ({
        ok: true,
        items: [
          {
            id: "n-1",
            kind: "note",
            instance: "app",
            title: "",
            startedAt: "2026-12-28T02:00:00Z",
            endedAt: "2026-12-28T02:45:00Z",
            link: null,
            excerpt: "纪要摘要预览",
          },
        ],
        limit: 20,
        offset: 0,
        hasMore: false,
      }),
      getMeeting: async (): Promise<HakenMeetingDetailResult> => ({
        ok: true,
        meeting: {
          id: "n-1",
          kind: "note",
          instance: "app",
          title: "",
          startedAt: "2026-12-28T02:00:00Z",
          endedAt: "2026-12-28T02:45:00Z",
          link: null,
          body: "SUM_MARK 整体结论摘要",
          noteSections: [
            {
              kind: "topics",
              items: [
                {
                  title: "TOPIC_TITLE_MARK 托盘与权限边界",
                  text: "TOPIC_DETAIL_MARK 敏感录制控制保留在原生端",
                  timestampSeconds: 65,
                  endSeconds: 185,
                },
              ],
            },
            {
              kind: "decisions",
              items: [
                {
                  text: "DECISION_MARK 先部署原生组件再开放设置链接",
                  owner: "DECISION_OWNER 张三",
                  timestampSeconds: 210,
                },
              ],
            },
            {
              kind: "action_items",
              items: [
                {
                  text: "ACTION_MARK 补齐完整纪要解析测试",
                  owner: "ACTION_OWNER 李四",
                  timestampSeconds: 300,
                },
              ],
            },
            {
              kind: "open_questions",
              items: [
                {
                  text: "OPENQ_MARK 旧版应用是否弹出更新提示",
                  owner: "OPENQ_OWNER 王五",
                  timestampSeconds: 420,
                },
              ],
            },
            {
              kind: "key_statements",
              items: [
                {
                  text: "KEYST_MARK 拒读后立即清空已加载正文",
                  owner: "KEYST_OWNER 赵六",
                  timestampSeconds: 510,
                },
              ],
            },
            {
              kind: "terms",
              items: [
                {
                  title: "TERM_MARK haken-desktop",
                  text: "TERM_DESC_MARK 受控只读会议与翻译桌面桥接",
                  heard: ["TERM_HEARD_MARK 哈肯桌面"],
                  timestampSeconds: 605,
                },
              ],
            },
          ],
          hasUnparsedStructured: true,
        },
      }),
      getMeetingStatus: async () => ({ ok: true, active: false }),
      translate: async () => ({ ok: false, code: "study_no_result", message: "none" }),
      openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
    };

    await using screen = await render(<MeetingsFixture bridge={bridge} />, { locale: "zh" });
    await userEvent.click(screen.getByRole("button", { name: "加载会议记录" }));
    const noteButton = screen.getByRole("button", { name: /会议纪要 ·/ });
    await expect.element(noteButton).toBeVisible();
    await userEvent.click(noteButton);

    for (const heading of ["议题", "结论", "待办", "待确认", "关键陈述", "术语"]) {
      await expect
        .element(screen.getByRole("heading", { name: heading, level: 4, exact: true }))
        .toBeVisible();
    }
    for (const marker of [
      "SUM_MARK 整体结论摘要",
      "TOPIC_TITLE_MARK 托盘与权限边界",
      "TOPIC_DETAIL_MARK 敏感录制控制保留在原生端",
      "01:05 – 03:05",
      "DECISION_MARK 先部署原生组件再开放设置链接",
      "DECISION_OWNER 张三",
      "03:30",
      "ACTION_MARK 补齐完整纪要解析测试",
      "ACTION_OWNER 李四",
      "05:00",
      "OPENQ_MARK 旧版应用是否弹出更新提示",
      "OPENQ_OWNER 王五",
      "07:00",
      "KEYST_MARK 拒读后立即清空已加载正文",
      "KEYST_OWNER 赵六",
      "08:30",
      "TERM_MARK haken-desktop",
      "TERM_DESC_MARK 受控只读会议与翻译桌面桥接",
      "听到的写法：TERM_HEARD_MARK 哈肯桌面",
      "10:05",
      "部分纪要内容无法解析，已显示其余内容。",
    ]) {
      await expect.element(screen.getByText(marker, { exact: false })).toBeVisible();
    }
  });

  it("keeps translation draft and single-in-flight busy guard across input edits and tab switches", async () => {
    let calls = 0;
    let resolveFirst: ((value: HakenTranslateResult) => void) | undefined;
    const bridge: DesktopHakenBridge = {
      listMeetings: async () => ({ ok: true, items: [], limit: 20, offset: 0, hasMore: false }),
      getMeeting: async () => ({ ok: false, code: "not_found", message: "missing" }),
      getMeetingStatus: async () => ({ ok: true, active: false }),
      translate: async () => {
        calls += 1;
        return new Promise<HakenTranslateResult>((resolve) => {
          resolveFirst = resolve;
        });
      },
      openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
    };

    await using screen = await render(<HakenSettingsPanel bridge={bridge} />);
    await expect
      .element(screen.getByRole("link", { name: "Open meetings" }))
      .toHaveAttribute("href", "/meetings");
    await userEvent.click(screen.getByRole("tab", { name: "Translation" }));

    const input = screen.getByLabelText("Text to translate");
    await userEvent.fill(input, "第一条输入");
    await userEvent.click(screen.getByRole("button", { name: "Translate" }));
    expect(calls).toBe(1);
    await expect.element(screen.getByRole("button", { name: "Translating…" })).toBeDisabled();

    // Edit draft while first call is in flight: stale result must be dropped and button stays busy.
    await userEvent.fill(input, "第二条输入");
    await expect.element(screen.getByRole("button", { name: "Translating…" })).toBeDisabled();
    await userEvent.click(screen.getByRole("tab", { name: "Meetings" }));
    await expect
      .element(screen.getByRole("link", { name: "Open meetings" }))
      .toHaveAttribute("href", "/meetings");
    await userEvent.click(screen.getByRole("tab", { name: "Translation" }));
    await expect.element(input).toHaveValue("第二条输入");
    await expect.element(screen.getByRole("button", { name: "Translating…" })).toBeDisabled();

    resolveFirst?.({
      ok: true,
      result: {
        direction: "zh_to_en",
        options: [{ tone: "casual", text: "Stale English output.", noteZh: "过期结果" }],
        expressions: [],
        provider: "local",
      },
    });
    await expect.element(screen.getByRole("button", { name: "Translate" })).toBeEnabled();
    await expect.element(screen.getByText("Stale English output.")).not.toBeInTheDocument();
    expect(calls).toBe(1);
  });
});

it("quotes only selected speech into the local draft and requires a new controlled read to follow its source", async () => {
  using cleanup = new DisposableStack();
  const host = EnvironmentId.make("meeting-fixture-local");
  const localProject = {
    id: ProjectId.make("meeting-project"),
    environmentId: host,
    title: "Launch checklist",
    workspaceRoot: "/synthetic/launch",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-12-28T01:00:00Z",
    updatedAt: "2026-12-28T01:00:00Z",
    scripts: [],
  };
  const remoteProject = {
    ...localProject,
    title: "Remote project",
    environmentId: EnvironmentId.make("meeting-fixture-remote"),
  };
  const sessionAtom = environmentSession.sessionStateAtom(host);
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(hostEnvironmentIdAtom, host),
      Atom.initialValue(environmentProjects.projectsAtom, [localProject, remoteProject]),
      Atom.initialValue(environmentThreadShells.visibleThreadShellsAtom, []),
      Atom.initialValue(
        sessionAtom,
        AsyncResult.success({
          authenticated: true,
          auth: {
            policy: "desktop-managed-local",
            bootstrapMethods: ["desktop-bootstrap"],
            sessionMethods: ["browser-session-cookie"],
            sessionCookieName: "t3_session",
          },
          permissions: [AuthOrchestrationOperateScope],
        }),
        { skipInitialRun: true },
      ),
    ],
  });
  cleanup.defer(() => registry.dispose());
  cleanup.defer(registry.mount(environmentProjects.projectsAtom));
  cleanup.defer(registry.mount(environmentThreadShells.visibleThreadShellsAtom));
  cleanup.defer(registry.mount(sessionAtom));
  const draftStore = useComposerDraftStore.getState();
  cleanup.defer(() => useComposerDraftStore.setState(draftStore, true));
  const threadId = ThreadId.make("meeting-fixture-thread");
  const draftId = DraftId.make("meeting-fixture-local-draft");
  const remoteDraftId = DraftId.make("meeting-fixture-remote-draft");
  const localProjectRef = scopeProjectRef(host, localProject.id);
  const remoteProjectRef = scopeProjectRef(remoteProject.environmentId, remoteProject.id);
  const staleScopedRef = scopeThreadRef(host, threadId);
  draftStore.setPrompt(staleScopedRef, "Text on a leftover scoped key");
  draftStore.setLogicalProjectDraftThreadId(
    scopedProjectKey(localProjectRef),
    localProjectRef,
    draftId,
    {
      threadId,
      environmentSelection: "auto",
      loadBalancedEnvironmentId: remoteProject.environmentId,
    },
  );
  draftStore.setLogicalProjectDraftThreadId(
    scopedProjectKey(remoteProjectRef),
    remoteProjectRef,
    remoteDraftId,
    { threadId },
  );
  draftStore.setPrompt(draftId, "Existing local draft text");
  draftStore.setPrompt(remoteDraftId, "Existing remote draft text");
  const workspace = Promise.withResolvers<{ envMode: "worktree"; startFromOrigin: boolean }>();
  trackPendingWorkspaceDefault(
    draftId,
    localProjectRef,
    { envMode: "local", startFromOrigin: false },
    workspace.promise,
  );
  const pendingWorkspace = readPendingWorkspaceDefault(draftId);
  expect(pendingWorkspace).not.toBeNull();
  const secondaryText = "Jo: Check the sign-off list before publishing.";
  const meeting = {
    id: "meeting/example/transcript/w0",
    kind: "transcript",
    instance: "fixture-app",
    title: "Launch readiness review",
    startedAt: "2026-12-28T02:00:00Z",
    endedAt: "2026-12-28T02:30:00Z",
    link: "https://example.invalid/synthetic",
    body: `Mina: We agreed to update the checklist.\n\n${secondaryText}\nMina: Leave the pilot date open.`,
    noteSections: [],
    hasUnparsedStructured: false,
  } as const;
  let detailReads = 0;
  const deniedRead = Promise.withResolvers<HakenMeetingDetailResult>();
  let holdDetail = false;
  const bridge: DesktopHakenBridge = {
    getMeetingStatus: async () => ({ ok: true, active: true }),
    listMeetings: async () => ({
      ok: true,
      items: [{ ...meeting, excerpt: "Synthetic launch discussion" }],
      limit: 20,
      offset: 0,
      hasMore: false,
    }),
    getMeeting: async ({ id }) => {
      expect(id).toBe(meeting.id);
      detailReads += 1;
      return holdDetail ? deniedRead.promise : { ok: true, meeting };
    },
    translate: async () => ({ ok: false, code: "study_no_result", message: "none" }),
    openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
  };
  const wrap = (child: React.ReactNode) => (
    <RegistryContext.Provider value={registry}>{child}</RegistryContext.Provider>
  );
  const readyView = wrap(<MeetingsFixture bridge={bridge} host={host} />);
  const screenshotDir = import.meta.env.VITE_HAKEN_MEETINGS_EVIDENCE;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1120, 900);
  const container = document.createElement("div");
  container.style.width = "1080px";
  await using screen = await render(readyView, { container });
  await userEvent.click(screen.getByRole("button", { name: "Refresh status" }));
  await expect.element(screen.getByText("Recording", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Load meetings" }));
  await userEvent.click(screen.getByRole("button", { name: /Launch readiness review/ }));
  const paragraph = screen.getByText(secondaryText, { exact: true });
  await expect.element(paragraph).toBeVisible();
  if (screenshotDir)
    await page.screenshot({ element: container, path: `${screenshotDir}/01-workspace.png` });

  const selected = "Check the sign-off list";
  await act(() => {
    const text = paragraph.element().firstChild!;
    const range = document.createRange();
    range.setStart(text, secondaryText.indexOf(selected));
    range.setEnd(text, secondaryText.indexOf(selected) + selected.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await userEvent.click(screen.getByRole("button", { name: "Quote selection" }));
  const dialog = page.getByRole("dialog", { name: "Quote in a thread draft" });
  await expect.element(dialog.getByText(selected, { exact: true })).toBeVisible();
  await expect.element(dialog.getByText(secondaryText, { exact: true })).not.toBeInTheDocument();
  await expect
    .element(dialog.getByRole("button", { name: "Draft in Remote project" }))
    .not.toBeInTheDocument();
  if (screenshotDir) await page.screenshot({ path: `${screenshotDir}/02-quote-dialog.png` });
  await userEvent.click(
    dialog.getByRole("button", { name: "Draft in Launch checklist", exact: true }),
  );
  await expect.element(dialog).not.toBeInTheDocument();
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    environmentId: host,
    environmentSelection: "manual",
    loadBalancedEnvironmentId: null,
  });
  expect(readPendingWorkspaceDefault(draftId)).toBe(pendingWorkspace);
  workspace.resolve({ envMode: "worktree", startFromOrigin: true });
  await pendingWorkspace;
  expect(draftStore.getDraftSession(draftId)).toMatchObject({
    envMode: "worktree",
    startFromOrigin: true,
    environmentId: host,
    environmentSelection: "manual",
  });
  expect(useComposerDraftStore.getState().getComposerDraft(staleScopedRef)).toMatchObject({
    prompt: "Text on a leftover scoped key",
    reviewComments: [],
  });
  const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
  expect(draft?.prompt).toContain("Existing local draft text");
  expect(draft?.reviewComments).toHaveLength(1);
  const [comment] = draft!.reviewComments;
  expect(comment).toMatchObject({
    diff: selected,
    sectionTitle: meeting.title,
    rangeLabel: "Paragraph 2",
  });
  expect(useComposerDraftStore.getState().getComposerDraft(remoteDraftId)?.prompt).toBe(
    "Existing remote draft text",
  );
  expect(
    useComposerDraftStore.getState().getComposerDraft(remoteDraftId)?.reviewComments,
  ).toHaveLength(0);
  expect(detailReads).toBe(2);
  const source = parseMeetingQuotePath(comment!.filePath);
  expect(source).toMatchObject({ host, meeting: meeting.id, paragraph: 2 });
  expect(comment!.filePath).not.toContain(selected);

  await screen.rerender(wrap(<WebQuoteCard comment={comment!} />));
  await expect
    .element(screen.getByRole("link", { name: "Open transcript at paragraph 2" }))
    .toBeVisible();
  if (screenshotDir)
    await page.screenshot({ element: container, path: `${screenshotDir}/03-draft-source.png` });

  await page.viewport(390, 1100);
  container.style.width = "390px";
  await screen.rerender(wrap(<MeetingsFixture bridge={bridge} host={host} source={source!} />));
  expect(detailReads).toBe(2);
  await userEvent.click(screen.getByRole("button", { name: "Open referenced meeting" }));
  await expect.element(paragraph).toBeVisible();
  expect(paragraph.element().closest("[aria-current=location]")).not.toBeNull();
  expect(container.scrollWidth).toBe(container.clientWidth);
  if (screenshotDir)
    await page.screenshot({ element: container, path: `${screenshotDir}/04-reference-narrow.png` });
  expect(detailReads).toBe(3);

  (screen.getByRole("button", { name: "Quote paragraph 2" }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  holdDetail = true;
  await userEvent.click(
    dialog.getByRole("button", { name: "Draft in Launch checklist", exact: true }),
  );
  await expect.element(dialog.getByText("Checking transcript access…")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await act(() => deniedRead.resolve({ ok: false, code: "read_denied", message: "off" }));
  await expect.element(screen.getByText("Meeting access is off")).toBeVisible();
  await expect.element(paragraph).not.toBeInTheDocument();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.reviewComments).toHaveLength(
    1,
  );
  if (screenshotDir)
    await page.screenshot({ element: container, path: `${screenshotDir}/05-denied.png` });

  holdDetail = false;
  await screen.rerender(wrap(<MeetingsFixture key="new-draft" bridge={bridge} host={host} />));
  await userEvent.click(screen.getByRole("button", { name: "Load meetings" }));
  await userEvent.click(screen.getByRole("button", { name: /Launch readiness review/ }));
  await userEvent.click(screen.getByRole("button", { name: "Quote paragraph 3" }));
  await userEvent.click(dialog.getByRole("button", { name: "New draft in Launch checklist" }));
  await expect.element(dialog).not.toBeInTheDocument();
  const newDraft = useComposerDraftStore.getState().getDraftSessionByProjectRef(localProjectRef);
  expect(newDraft).toMatchObject({ environmentId: host, environmentSelection: "manual" });
  expect(newDraft?.draftId).not.toBe(draftId);
  expect(
    useComposerDraftStore.getState().getComposerDraft(newDraft!.draftId)?.reviewComments,
  ).toMatchObject([{ diff: "Mina: Leave the pilot date open.", rangeLabel: "Paragraph 3" }]);
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.reviewComments).toHaveLength(
    1,
  );

  await userEvent.click(screen.getByRole("button", { name: "Quote paragraph 1" }));
  const firstDraft = dialog.getByRole("button", {
    name: /Draft in Launch checklist Draft [12] · Existing local draft text/,
  });
  const secondDraft = dialog.getByRole("button", {
    name: /^Draft in Launch checklist Draft [12](?! · Existing local draft text)/,
  });
  await expect.element(firstDraft).toBeVisible();
  await expect.element(secondDraft).toBeVisible();
  expect(firstDraft.element()).not.toBe(secondDraft.element());
  if (screenshotDir) await page.screenshot({ path: `${screenshotDir}/06-same-project-drafts.png` });
  await userEvent.click(firstDraft);
  await expect.element(dialog).not.toBeInTheDocument();
  expect(draftStore.getComposerDraft(draftId)?.reviewComments).toMatchObject([
    { diff: selected },
    { diff: "Mina: We agreed to update the checklist." },
  ]);
  expect(draftStore.getComposerDraft(newDraft!.draftId)?.reviewComments).toHaveLength(1);
});

it("offers a retry for an unsupported local version and distinguishes an empty archive", async () => {
  let old = true;
  const bridge: DesktopHakenBridge = {
    getMeetingStatus: async () => ({ ok: false, code: "haken_outdated", message: "old" }),
    listMeetings: async () =>
      old
        ? { ok: false, code: "haken_outdated", message: "old" }
        : { ok: true, items: [], limit: 20, offset: 0, hasMore: false },
    getMeeting: async () => ({ ok: false, code: "not_found", message: "missing" }),
    translate: async () => ({ ok: false, code: "study_no_result", message: "none" }),
    openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
  };
  await using screen = await render(
    <HakenMeetingsSurface bridge={undefined} host={null} sourceToken={undefined} />,
  );
  await expect
    .element(screen.getByText("Available only in the macOS desktop app", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Load meetings" }))
    .not.toBeInTheDocument();
  await screen.rerender(<MeetingsFixture bridge={bridge} />);
  await userEvent.click(screen.getByRole("button", { name: "Load meetings" }));
  await expect
    .element(screen.getByText("The local version does not support reading meeting records."))
    .toBeVisible();
  old = false;
  await userEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
  await expect.element(screen.getByText("No matching meetings")).toBeVisible();
});

it("opens the referenced paragraph on its transcript page and keeps the original numbering", async () => {
  const host = "meeting-fixture-local";
  const lines = Array.from({ length: 83 }, (_, index) => `Synthetic line ${index + 1}.`);
  const meeting = {
    id: "long-archive",
    kind: "transcript",
    instance: "fixture-app",
    title: "Long fixture",
    startedAt: "2026-12-28T02:00:00Z",
    endedAt: "2026-12-28T02:30:00Z",
    link: null,
    body: lines.join("\n"),
    noteSections: [],
    hasUnparsedStructured: false,
  } as const;
  const source = {
    host,
    meeting: meeting.id,
    paragraph: 82,
    mark: paragraphMark(meeting, lines[81]!),
  };
  const bridge: DesktopHakenBridge = {
    getMeetingStatus: async () => ({ ok: true, active: false }),
    listMeetings: async () => ({ ok: true, items: [], limit: 20, offset: 0, hasMore: false }),
    getMeeting: async () => ({ ok: true, meeting }),
    translate: async () => ({ ok: false, code: "study_no_result", message: "none" }),
    openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
  };
  await using screen = await render(
    <MeetingsFixture bridge={bridge} host={host} source={source} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Open referenced meeting" }));
  await expect.element(screen.getByText("Transcript page 3 of 3")).toBeVisible();
  await expect.element(screen.getByText("Synthetic line 82.", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Synthetic line 1.", { exact: true }))
    .not.toBeInTheDocument();
  const paragraph = screen.getByText("Synthetic line 82.", { exact: true });
  await userEvent.tripleClick(paragraph, { position: { x: 12, y: 8 } });
  const quoteSelection = screen.getByRole("button", { name: "Quote selection", exact: true });
  await expect.element(quoteSelection).toBeEnabled();
  expect(quoteSelection.element().closest("section")).toBe(paragraph.element().closest("section"));
  await userEvent.click(quoteSelection);
  const dialog = page.getByRole("dialog", { name: "Quote in a thread draft" });
  await expect.element(dialog.getByText("Synthetic line 82.", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Synthetic line 83.")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  const lastParagraph = screen.getByText("Synthetic line 83.", { exact: true });
  await act(() => {
    const range = document.createRange();
    range.setStart(paragraph.element().firstChild!, 0);
    range.setEnd(lastParagraph.element().firstChild!, 4);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await expect.element(quoteSelection).toBeDisabled();

  await userEvent.tripleClick(lastParagraph, { position: { x: 12, y: 8 } });
  await expect.element(quoteSelection).toBeEnabled();
  expect(quoteSelection.element().closest("section")).toBe(
    lastParagraph.element().closest("section"),
  );
  await userEvent.click(quoteSelection);
  await expect.element(dialog.getByText("Synthetic line 83.", { exact: true })).toBeVisible();
  await expect
    .element(dialog.getByText("Synthetic line 82.", { exact: true }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Previous", exact: true }));
  await expect.element(screen.getByText("Transcript page 2 of 3")).toBeVisible();
  await expect.element(screen.getByText("Paragraph 41", { exact: true })).toBeVisible();
});
