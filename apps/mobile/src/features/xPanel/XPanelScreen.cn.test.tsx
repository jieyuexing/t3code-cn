// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the point is the real screen's click-to-delivery wiring; only native views, stores and the server are stood in.
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { RegistryContext } from "@effect/atom-react";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { getMessages, isMsg, type Msg } from "gt-react-native";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { v2ThreadShell } from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";

type Children = { readonly children?: ReactNode };
type Shell = ReturnType<typeof presentThreadShell>;
type Press = {
  readonly accessibilityLabel?: string;
  readonly onPress?: () => void;
};

const app = vi.hoisted(() => ({
  threads: undefined as unknown,
  operable: true,
  drafts: new Map<string, string>(),
  /** 主会话 ID → 服务器回应前要等的事。 */
  replies: new Map<string, Promise<void>>(),
  requests: [] as string[],
  dispatched: [] as Array<unknown>,
  alerts: [] as string[],
  injected: [] as string[],
  web: undefined as unknown,
  surface: undefined as unknown,
  bar: undefined as undefined | { readonly onTouchStart: () => void },
  mounts: 0,
  live: false,
  keyboard: 0,
}));

vi.mock("react-native", () => {
  const Box = (props: Children) => <div>{props.children}</div>;
  return {
    View: (
      props: Children & { readonly onTouchStart?: () => void; readonly onTouchEnd?: unknown },
    ) => {
      if (props.onTouchEnd) app.surface = props;
      else if (props.onTouchStart) app.bar = { onTouchStart: props.onTouchStart };
      return <div>{props.children}</div>;
    },
    ScrollView: Box,
    TextInput: () => null,
    Share: { share: () => {} },
    Platform: { OS: "android", select: (value: { android?: unknown }) => value.android },
    Pressable: (props: Children & Press) => (
      <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
        {props.children}
      </button>
    ),
  };
});
vi.mock("react-native-webview", async () => {
  const { useEffect, useImperativeHandle } = await import("react");
  return {
    WebView: (props: { readonly ref: React.Ref<unknown> }) => {
      app.web = props;
      useEffect(() => {
        app.mounts += 1;
        app.live = true;
        return () => {
          app.live = false;
        };
      }, []);
      useImperativeHandle(
        props.ref,
        () => ({
          injectJavaScript: (script: string) => app.injected.push(script),
          reload: () => {},
        }),
        [],
      );
      return null;
    },
  };
});
vi.mock("react-native-webview/lib/NativeRNCWebViewModule", () => ({ default: {} }));
vi.mock("react-native-reanimated", () => ({
  default: { View: () => null },
  FadeOut: { duration: () => undefined },
}));
vi.mock("react-native-keyboard-controller", () => ({ useKeyboardState: () => app.keyboard }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
  useIsFocused: () => true,
  useNavigation: () => ({ dispatch: (action: unknown) => app.dispatched.push(action) }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => {} }));

vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: Children) => <p>{props.children}</p>,
}));
vi.mock("../../components/ui/WorkspaceAppBar.android", () => ({
  useHasWorkspaceAppBar: () => true,
  WorkspaceAppBar: (props: { readonly title?: string }) => <h1>{props.title}</h1>,
}));
vi.mock("../../components/ui/useToolbarLayout", () => ({
  useToolbarLayout: () => ({ height: 48, paddingTop: 0, paddingBottom: 0 }),
}));
vi.mock("../layout/useSidebarToggle", () => ({ useSidebarToggle: () => null }));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../components/ui/AndroidScreenHeader.android", () => ({
  AndroidHeaderIconButton: (props: Press) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress} />
  ),
}));
vi.mock("../../components/ui/AndroidAnchoredMenu.android", () => ({
  AndroidAnchoredMenu: (props: {
    readonly actions: ReadonlyArray<{ readonly title: string }>;
    readonly children?: ReactNode | ((open: () => void) => ReactNode);
  }) => (
    <div>
      {typeof props.children === "function" ? props.children(() => {}) : props.children}
      {props.actions.map((item) => (
        <span key={item.title}>{item.title}</span>
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/IconButton", () => ({ IconButton: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ListSection", () => ({ ListSection: () => null }));
vi.mock("../../components/ui/SearchField", () => ({ SearchField: () => null }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: Children & { readonly title: string }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("../../components/ui/Toast", () => ({
  Toast: (props: {
    readonly message: string;
    readonly action?: { readonly label: string; readonly onPress: () => void };
  }) => (
    <output>
      {props.message}
      {props.action ? (
        <button type="button" onClick={props.action.onPress}>
          {props.action.label}
        </button>
      ) : null}
    </output>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (_title: string, message: string) => app.alerts.push(message),
  confirm: () => {},
}));

vi.mock("../../lib/appState", () => ({ useAppForeground: () => true }));
vi.mock("../../lib/backHandler", () => ({ useHardwareBack: () => {} }));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: async () => true }));
vi.mock("../../lib/rootNavigation", () => ({
  rootNavigationRef: {
    isReady: () => true,
    dispatch: (action: unknown) => app.dispatched.push(action),
    getCurrentRoute: () => ({ key: "x", name: "Home" }),
  },
}));
vi.mock("../../lib/uuid", () => {
  let next = 0;
  return { uuidv4: () => `id-${++next}` };
});
vi.mock("../../lib/webViewDecelerationRate", () => ({ webViewDecelerationRate: undefined }));
vi.mock("../layout/workspace/workspace-detail-selection", () => ({
  selectWorkspaceDetail: (detail: unknown) => detail,
}));
vi.mock("../layout/workspace/SharedSlotTitle", () => ({ SharedSlotTitle: () => null }));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabsSelector: () => true,
}));
vi.mock("../layout/workspace/navigation-tabs", () => ({ useEnabledNavigationTabs: () => [] }));
vi.mock("../layout/workspace/useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => () => {},
}));
vi.mock("../home/FabScrollContext", () => ({ useSuppressAndroidHomeFab: () => {} }));
vi.mock("../home/WorkspaceConnectionTitle", () => ({ WorkspaceConnectionTitle: () => null }));
vi.mock("../settings/settings-navigation", () => ({ openSettings: () => {} }));
vi.mock("../threads/thread-inspector-navigation", () => ({
  useOpenThread: () => (ref: unknown) => app.dispatched.push(ref),
}));

vi.mock("../../state/threads", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const Effect = await import("effect/Effect");
  const { appAtomRegistry } = await import("../../state/atom-registry");
  const threads = Atom.make<ReadonlyArray<Shell>>([]).pipe(Atom.keepAlive);
  app.threads = threads;
  return {
    steadyNavigationThreadShellsAtom: threads,
    environmentThreadShells: {
      threadShellsAtom: threads,
      navigationThreadShellsAtom: threads,
      threadShellAtom: (ref: { readonly threadId: string }) =>
        Atom.make((get) => get(threads).find((shell) => shell.id === ref.threadId) ?? null),
    },
    threadEnvironment: {
      createResearch: {
        label: "create",
        run: (
          _registry: unknown,
          {
            input,
          }: {
            input: {
              targetThreadId: string;
              main: { id: string; runtimeMode: string; interactionMode: string };
            };
          },
        ) =>
          Effect.promise(async () => {
            app.requests.push(input.main.id);
            await app.replies.get(input.main.id);
            appAtomRegistry.set(threads, [
              ...appAtomRegistry.get(threads),
              thread(input.targetThreadId, input.main.id, input.main),
            ]);
          }),
      },
    },
  };
});
vi.mock("../../state/preferences", () => ({ saveMobilePreferences: { run: () => {} } }));
vi.mock("../../state/thread-row-permissions-atom", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    threadRowPermissionsAtom: Atom.readable(
      () => new Map([["env", { canOperateThread: app.operable }]]),
    ),
  };
});
vi.mock("../../state/thread-outbox", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return { threadOutboxManager: { queuedMessagesByThreadKeyAtom: Atom.make({}) } };
});
vi.mock("../../state/use-composer-drafts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    composerDraftsAtom: Atom.make({}),
    createNewTaskDraft: () => "new-task",
    waitForComposerDraftsLoaded: async () => {},
    getComposerDraftSnapshot: (key: string) => ({ text: app.drafts.get(key) ?? "" }),
    insertComposerDraftContext: (key: string, insertion: { text: string }) => {
      app.drafts.set(key, `${app.drafts.get(key) ?? ""}${insertion.text}`);
      return true;
    },
    setComposerDraftText: (key: string, text: string) => app.drafts.set(key, text),
  };
});

vi.mock("./ScriptsSheet.cn", () => ({ ScriptsSheet: () => null }));
vi.mock("./StudySheet.cn", () => ({ StudySheet: () => null }));
vi.mock("./browserHub.cn", () => ({
  hubJson: async () => null,
  hubRequest: async () => null,
  useBrowserHubEnvironment: () => null,
}));
vi.mock("./browserStorage.cn", () => ({
  readStoredJson: () => null,
  writeStoredJson: async () => {},
}));
vi.mock("./userscriptStore.cn", () => ({
  injectableScripts: () => [],
  loadGmValues: () => ({}),
  loadLibrary: () => ({ scripts: [], overrides: {} }),
  loadSources: () => ({}),
  saveGmValues: () => {},
  saveLibrary: () => {},
  syncLibrary: async () => ({ ok: false, message: "" }),
  withGmValue: () => ({}),
}));
vi.mock("./userscriptXhr.cn", () => ({
  gmDownloadReplyScript: () => "",
  gmMenuScript: () => "",
  gmNotifyScript: () => "",
  gmXhrReplyScript: () => "",
  runGmXhr: () => {},
  setDubScopeVisible: () => {},
  abortGmXhr: () => {},
  stopDubScope: () => {},
}));
vi.mock("./videoDiscussionStore.cn", () => ({ loadVideoDiscussions: () => ({ items: [] }) }));

import { appAtomRegistry } from "../../state/atom-registry";
import { ResearchHost } from "../research/ResearchHost.cn";
import { dismissResearchNotice, researchNoticeAtom } from "../research/mobileResearch.cn";
import zhFork from "../../i18n/translations-cn/zh.json";
import zhUpstream from "../../i18n/translations/zh.json";
import { OPEN_IN_SYSTEM_BROWSER } from "./BrowserSheets.cn";
import { resolveStudyNotice, studyNotice } from "./studyLogic.cn";
import { X_PANEL_TAB_LABELS } from "./xPanelTab.cn";
import { BROWSER_AI_PRESETS } from "./browserQuote.cn";
import { XPanelScreen } from "./XPanelScreen.cn";

function thread(
  id: string,
  mainId?: string,
  settings?: { readonly runtimeMode: string; readonly interactionMode: string },
): Shell {
  const shell = presentThreadShell(EnvironmentId.make("env"), {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    title: id,
  });
  const tags = mainId ? [ThreadTag.make(researchTagFor(ThreadId.make(mainId)))] : [];
  const { runtimeMode, interactionMode } = settings ?? shell;
  return {
    ...shell,
    runtimeMode: runtimeMode as Shell["runtimeMode"],
    interactionMode: interactionMode as Shell["interactionMode"],
    source: { ...shell.source, tags },
  };
}

const setThreads = (list: ReadonlyArray<Shell>) =>
  appAtomRegistry.set(app.threads as Parameters<typeof appAtomRegistry.set>[0], list);
const threads = () =>
  appAtomRegistry.get(app.threads as Parameters<typeof appAtomRegistry.get>[0]) as Shell[];
/** 按新建顺序找子会话。 */
const childrenOf = (mainId: string) =>
  threads().filter((shell) => shell.source.tags?.includes(researchTagFor(ThreadId.make(mainId))));
const draftOf = (shell: Shell) => app.drafts.get(`env:${shell.id}`) ?? "";
const opened = (shell: Shell) => ({
  name: "Thread",
  params: { environmentId: "env", threadId: shell.id },
});

/** 下一条提示出现时完成；建好和「设置没同步到」都经它。 */
const nextNotice = () =>
  new Promise<string>((resolve) => {
    const stop = appAtomRegistry.subscribe(researchNoticeAtom, (notice) => {
      if (!notice) return;
      stop();
      resolve(notice.message);
    });
  });

/** 回传一条取引文请求，等到它弹出提示。防重记在模块里，用例结束前不能留着没回传的请求。 */
const finish = async (requestId: string) => {
  const noticed = nextNotice();
  await reply(requestId);
  await act(async () => void (await noticed));
};

const roots: Root[] = [];
let container: HTMLDivElement;

const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`没有按钮：${name}`);
    found.click();
  });
const sheetOpen = () => container.querySelector('section[aria-label="AI"]') !== null;
const clickChild = async (main: string) => {
  if (!sheetOpen()) await press("AI");
  await press(`Create a child thread under “${main}”`);
};

const web = () =>
  app.web as {
    onMessage: (event: { nativeEvent: { data: string; url: string } }) => void;
    onOpenWindow: (event: { nativeEvent: { targetUrl: string } }) => void;
    onNavigationStateChange: (state: { url: string; loading: boolean }) => void;
  };
/** 页面脚本还没回传的取引文请求。 */
const quoteRequests = () =>
  app.injected.flatMap((script) =>
    script.includes('m.type="quote"') ? script.match(/m\.requestId="([^"]+)"/)![1]! : [],
  );
const reply = (requestId: string, kind = "selection", pageUrl = "https://x.com/home") =>
  act(async () => {
    web().onMessage({
      nativeEvent: {
        url: "https://x.com/home",
        data: JSON.stringify({
          __t3cn: 1,
          type: "quote",
          requestId,
          kind,
          pageUrl,
          text: "12 条原则",
        }),
      },
    });
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  app.operable = true;
  appAtomRegistry.refresh(threadRowPermissionsAtom);
  app.drafts.clear();
  app.replies.clear();
  app.requests = [];
  app.dispatched = [];
  app.alerts = [];
  app.injected = [];
  app.bar = undefined;
  app.mounts = 0;
  app.keyboard = 0;
  container = document.createElement("div");
  const root = createRoot(container);
  roots.push(root);
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <XPanelScreen />
        <ResearchHost />
      </RegistryContext.Provider>,
    ),
  );
  act(() => setThreads([thread("a"), thread("b"), thread("child", "a")]));
});

afterEach(() => {
  act(() => dismissResearchNotice());
  for (const root of roots.splice(0)) act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("closes the panel at once, writes the new child's draft unsent, and only opens it on request", async () => {
  await press("AI");
  // 子会话行不能再挂子会话。
  expect(button("Create a child thread under “child”")).toBeUndefined();
  await press("Summarize page");
  await press("Create a child thread under “a”");
  expect(sheetOpen()).toBe(false);
  expect(app.requests).toEqual([]);

  await finish(quoteRequests()[0]!);
  const child = childrenOf("a").at(-1)!;
  expect(app.requests).toEqual(["a"]);
  expect([...app.drafts.keys()]).toEqual([`env:${child.id}`]);
  expect(draftOf(child)).toContain("t3-context://");
  expect(draftOf(child).endsWith(BROWSER_AI_PRESETS[0]!.prompt)).toBe(true);
  expect(container.textContent).toContain("Child thread created under “a”");
  expect(app.dispatched).toEqual([]);
  expect(sheetOpen()).toBe(false);

  await press("Open");
  expect(app.dispatched).toEqual([opened(child)]);
});

it("counts a tap as in flight until the child is done, so reopening cannot double it", async () => {
  const gate = Promise.withResolvers<void>();
  app.replies.set("a", gate.promise);
  const busy = "A child thread is already being created under this thread.";

  // 引文还没回传。
  await clickChild("a");
  await clickChild("a");
  expect(sheetOpen()).toBe(false);
  expect([app.alerts, quoteRequests().length]).toEqual([[busy], 1]);

  // 引文到了，电脑还没回应。
  await reply(quoteRequests()[0]!);
  await clickChild("a");
  expect([app.alerts, quoteRequests().length]).toEqual([[busy, busy], 1]);

  const ready = nextNotice();
  await act(async () => {
    gate.resolve();
    await ready;
  });
  expect(app.requests).toEqual(["a"]);

  // 结束后放开。
  await clickChild("a");
  await finish(quoteRequests()[1]!);
  expect(app.requests).toEqual(["a", "a"]);
});

it("builds two main threads' children side by side, each notice opening its own", async () => {
  const gate = Promise.withResolvers<void>();
  app.replies.set("a", gate.promise);
  await clickChild("a");
  await reply(quoteRequests()[0]!);
  await clickChild("b");

  // a 先建完时 b 还在取引文，b 照样要建。
  const readyA = nextNotice();
  await act(async () => {
    gate.resolve();
    await readyA;
  });
  const openA = appAtomRegistry.get(researchNoticeAtom)!.action!.run;
  await finish(quoteRequests()[1]!);
  const [childA, childB] = [childrenOf("a").at(-1)!, childrenOf("b")[0]!];
  expect([draftOf(childA), draftOf(childB)].every((text) => text.includes("t3-context://"))).toBe(
    true,
  );
  expect(app.dispatched).toEqual([]);

  await press("Open");
  openA();
  expect(app.dispatched).toEqual([opened(childB), opened(childA)]);
});

it("never jumps or touches a panel opened while the computer was still answering", async () => {
  const gate = Promise.withResolvers<void>();
  app.replies.set("a", gate.promise);
  await clickChild("a");
  await reply(quoteRequests()[0]!);
  act(() => {
    web().onNavigationStateChange({ url: "https://x.com/elsewhere", loading: false });
    web().onOpenWindow({ nativeEvent: { targetUrl: "https://example.com/new" } });
  });
  await press("AI");

  const ready = nextNotice();
  await act(async () => {
    gate.resolve();
    await ready;
  });
  expect(app.dispatched).toEqual([]);
  expect(sheetOpen()).toBe(true);
});

it("creates nothing when the preset needs a selection the page has not got", async () => {
  await press("AI");
  await press("Explain selected text");
  await press("Create a child thread under “a”");
  await reply(quoteRequests()[0]!, "page");
  expect(app.alerts).toEqual([
    "To explain selected text, press and hold on the page and select some text.",
  ]);
  expect([app.requests, app.drafts.size]).toEqual([[], 0]);

  // 换到别的页后才读到的选区也不算。
  await press("AI");
  await press("Explain selected text");
  await press("Create a child thread under “a”");
  await reply(quoteRequests()[1]!, "selection", "https://x.com/elsewhere");
  expect(app.alerts).toHaveLength(2);
  expect([app.requests, app.drafts.size]).toEqual([[], 0]);

  // 没建成也放开。
  await clickChild("a");
  await finish(quoteRequests()[2]!);
  expect(app.requests).toEqual(["a"]);
});

it("offers no child button without permission, and ignores it while the sheet is sending", async () => {
  await press("AI");
  await act(async () => {
    [...container.querySelectorAll("button")].find((item) => item.textContent === "b")!.click();
  });
  await press("Create a child thread under “a”");
  expect(sheetOpen()).toBe(true);
  expect(quoteRequests()).toHaveLength(1);

  app.operable = false;
  act(() => appAtomRegistry.refresh(threadRowPermissionsAtom));
  await reply(quoteRequests()[0]!);
  await press("AI");
  expect(button("Create a child thread under “a”")).toBeUndefined();
});

it("浏览器标题、系统浏览器菜单和查词工具提示使用英文源文案并保留中文译文", async () => {
  const zh: Record<string, unknown> = { ...zhFork, ...zhUpstream };
  const translated = (message: string | Msg) => {
    if (!isMsg(message)) throw new Error("词条缺少 GT 键");
    return zh[message.$_hash];
  };
  expect(container.querySelector("h1")?.textContent).toBe("Browser");
  expect(translated(X_PANEL_TAB_LABELS.x)).toBe("浏览器");
  expect(container.textContent).toContain("Open in system browser");
  expect(translated(OPEN_IN_SYSTEM_BROWSER)).toBe("在系统浏览器打开");

  const notice = studyNotice({ status: "error", code: "haken_missing", message: "" });
  if (typeof notice !== "object" || notice === null) throw new Error("查词提示缺少占位变量");
  expect(resolveStudyNotice(notice, await getMessages())).toBe(
    "Language tools are unavailable because haken isn’t installed on the computer",
  );
  expect(translated(notice)).toEqual(["电脑上没装 ", ["tool"], "，划词学英语不可用"]);
});

const emitTouch = (phase: "onTouchStart" | "onTouchEnd", pageY: number) =>
  (app.surface as Record<typeof phase, (event: unknown) => void>)[phase]({
    nativeEvent: { pageY, touches: phase === "onTouchStart" ? [{}] : [] },
  });
const emitScroll = (y: number) =>
  (app.web as { onScroll: (event: unknown) => void }).onScroll({
    nativeEvent: {
      contentOffset: { y },
      contentSize: { height: 3000 },
      layoutMeasurement: { height: 700 },
    },
  });
const touch = (phase: "onTouchStart" | "onTouchEnd", pageY: number) =>
  act(async () => emitTouch(phase, pageY));
const scrollTo = (y: number) => act(async () => emitScroll(y));
/** 抬手和下一条惯性滚动在同一批里送到，中间没有重渲染。 */
const liftWithScroll = (pageY: number, y: number) =>
  act(async () => {
    emitTouch("onTouchEnd", pageY);
    emitScroll(y);
  });
/** 不经手指滚到 800 收起两栏；返回拨表用的函数。 */
const collapse = async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
  await scrollTo(800);
  expect(button("AI")).toBeUndefined();
  return (elapsed: number) => clock.mockReturnValue(10_000 + elapsed);
};

it("手指按着滚动时顶栏不动，抬手才收起", async () => {
  await touch("onTouchStart", 600);
  await scrollTo(200);
  expect(button("AI")).toBeDefined();

  await touch("onTouchEnd", 400);
  expect(button("AI")).toBeUndefined();
});

it("页面滚不动时向下拖一下也能叫回顶栏", async () => {
  await scrollTo(200);
  expect(button("AI")).toBeUndefined();

  // 点一下不算。
  await touch("onTouchStart", 300);
  await touch("onTouchEnd", 310);
  expect(button("AI")).toBeUndefined();

  await touch("onTouchStart", 300);
  await touch("onTouchEnd", 500);
  expect(button("AI")).toBeDefined();
});

it("抬手和惯性滚动同批到达时，刚决定的收起不被盖掉", async () => {
  await touch("onTouchStart", 600);
  await scrollTo(70);
  await liftWithScroll(530, 80);
  expect(button("AI")).toBeUndefined();
});

it("抬手和惯性滚动同批到达时，刚决定的展开不被盖掉", async () => {
  (await collapse())(1000);
  await touch("onTouchStart", 300);
  await scrollTo(770);
  await liftWithScroll(330, 765);
  expect(button("AI")).toBeDefined();
});

it("抬手和惯性滚动同批到达时，向下拖的兜底不被盖掉", async () => {
  (await collapse())(1000);
  await touch("onTouchStart", 300);
  await liftWithScroll(420, 790);
  expect(button("AI")).toBeDefined();
});

it("换了 WebView 后第一次下滑就能收起", async () => {
  await collapse();
  await act(async () =>
    web().onOpenWindow({ nativeEvent: { targetUrl: "https://example.com/new" } }),
  );
  expect(button("AI")).toBeDefined();
  await scrollTo(70);
  expect(button("AI")).toBeUndefined();
});

it("刚收起就反向拖，不被锁定期吞掉", async () => {
  (await collapse())(100);
  await touch("onTouchStart", 300);
  await scrollTo(770);
  await touch("onTouchEnd", 340);
  expect(button("AI")).toBeDefined();
});

it("键盘弹着时抬手不改两栏", async () => {
  await collapse();
  app.keyboard = 300;
  await act(async () =>
    web().onNavigationStateChange({
      url: (app.web as { source: { uri: string } }).source.uri,
      loading: false,
    }),
  );
  await touch("onTouchStart", 300);
  await touch("onTouchEnd", 500);
  expect(button("AI")).toBeUndefined();
});

it("在顶栏上开着菜单时网页自己滚动不收起，再碰网页才恢复判定", async () => {
  await act(async () => app.bar?.onTouchStart());
  await scrollTo(800);
  expect(button("AI")).toBeDefined();

  await touch("onTouchStart", 300);
  await touch("onTouchEnd", 300);
  await scrollTo(900);
  expect(button("AI")).toBeUndefined();
});

it("渲染进程退出后两栏回来并重挂一次，接着再退就停下等人点刷新", async () => {
  const gone = () =>
    act(async () => (app.web as { onRenderProcessGone?: () => void }).onRenderProcessGone?.());
  await collapse();
  await gone();
  expect([button("AI") !== undefined, app.mounts, app.live]).toEqual([true, 2, true]);

  await gone();
  expect([app.mounts, app.live]).toEqual([2, false]);

  await press("Reload");
  expect([app.mounts, app.live]).toEqual([3, true]);
});

const sourceUrl = () => (app.web as { source: { uri: string } }).source.uri;
const crash = () => (app.web as { onRenderProcessGone?: () => void }).onRenderProcessGone?.();

it("渲染进程退出和新开标签同批到达时，不把新标签换回旧网址", async () => {
  await act(async () => {
    web().onOpenWindow({ nativeEvent: { targetUrl: "https://example.com/after" } });
    crash();
  });
  expect(sourceUrl()).toBe("https://example.com/after");
  // 那次退出不算新标签的：它自己第一次退出仍自动重挂。
  await act(async () => void crash());
  expect([app.live, sourceUrl()]).toEqual([true, "https://example.com/after"]);
});

it("渲染进程退出和同一标签换网址同批到达时，按新网址重挂", async () => {
  await act(async () => {
    web().onNavigationStateChange({ url: "https://example.com/after", loading: false });
    crash();
  });
  expect([app.live, app.mounts, sourceUrl()]).toEqual([true, 2, "https://example.com/after"]);
});

it("渲染进程退出后 AI 面板不再展示旧视频进度", async () => {
  await act(async () =>
    web().onNavigationStateChange({
      url: "https://www.youtube.com/watch?v=videoAAAAAA",
      loading: false,
    }),
  );
  await press("AI");
  const requestId = app.injected.at(-1)!.match(/id-\d+/)![0];
  await act(async () =>
    web().onMessage({
      nativeEvent: {
        url: "https://www.youtube.com/watch?v=videoAAAAAA",
        data: JSON.stringify({
          __t3cn: 1,
          type: "video-context",
          requestId,
          candidates: [
            {
              index: 0,
              count: 1,
              currentTime: 95,
              duration: 300,
              paused: false,
              ended: false,
              visibleRatio: 0.9,
              visibleArea: 96_000,
              tweetUrl: "",
              tweetHasTime: false,
              isQuotedTweet: false,
              title: "Demo Talk",
              cues: [{ start: 94, text: "Let's dig into it." }],
            },
          ],
        }),
      },
    }),
  );
  expect(container.textContent).toContain("Demo Talk");
  await act(async () => void crash());
  expect(container.textContent).not.toContain("Demo Talk");
});

it("没有触摸事件（读屏、键盘）打开「更多」时网页滚动也不收起", async () => {
  await press("More");
  await scrollTo(800);
  expect(button("AI")).toBeDefined();
});
