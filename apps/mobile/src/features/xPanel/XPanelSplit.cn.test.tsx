// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the bug only shows with the real navigation container under the split, which needs native modules replaced to render.
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackActions,
  StackRouter,
  useNavigationBuilder,
  type DefaultNavigatorOptions,
  type ParamListBase,
  type StackNavigationState,
} from "@react-navigation/native";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { WorkspacePaneStateContext } from "../layout/adaptive-workspace-context";
import {
  currentWorkspaceSelections,
  recordWorkspaceSelections,
  rememberWorkspaceThread,
} from "../layout/workspace/workspace-selection-store";
import { XPanelSplit } from "./XPanelSplit.cn";

const ui = vi.hoisted(() => ({
  openList: () => {},
  pick: (_thread: { environmentId: string; id: string }) => {},
  selected: null as string | null,
  drawerOpen: false,
  openLinked: (_thread: { environmentId: string; threadId: string }) => {},
  dispatch: (_action: { type: string }) => {},
  selectDetail: (_detail: unknown) => {},
  mounted: [] as string[],
}));

vi.mock("react-native", () => {
  const View = (props: { children?: ReactNode }) => <div>{props.children}</div>;
  return {
    AppState: { addEventListener: () => {} },
    Dimensions: { get: () => ({ width: 1180, height: 820 }) },
    I18nManager: { getConstants: () => ({ isRTL: false }) },
    Platform: { OS: "ios", isPad: true, select: (value: { ios?: unknown }) => value.ios },
    Pressable: View,
    View,
    useWindowDimensions: () => ({ width: 1180, height: 820 }),
  };
});
vi.mock("react-native-gesture-handler", () => {
  const pan = { onStart: () => pan, onUpdate: () => pan, onFinalize: () => pan };
  return {
    Gesture: { Pan: () => pan },
    GestureDetector: (props: { children: ReactNode }) => props.children,
  };
});
vi.mock("react-native-keyboard-controller", () => ({ useKeyboardState: () => 0 }));
vi.mock("react-native-reanimated", () => ({ runOnJS: (run: unknown) => run }));
vi.mock("react-native-safe-area-context", async () => {
  const { createContext } = await import("react");
  const insets = { top: 24, bottom: 20, left: 0, right: 0 };
  return { SafeAreaInsetsContext: createContext(insets), useSafeAreaInsets: () => insets };
});
vi.mock("@react-navigation/elements", async () => ({
  HeaderHeightContext: (await import("react")).createContext(0),
}));
vi.mock("expo-linking", () => ({}));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/IconButton", () => ({
  IconButton: (props: { accessibilityLabel: string; onPress: () => void }) => {
    if (props.accessibilityLabel === "会话列表") ui.openList = props.onPress;
    return null;
  },
}));
vi.mock("../../native/native-layout-metrics", () => ({
  useDeviceType: () => "pad",
  useNativeLayoutMetrics: () => null,
}));
vi.mock("../../native/NativeWorkspaceColumns", () => ({}));
vi.mock("../../lib/layout", () => ({}));
vi.mock("../../lib/useMobileNavigationTheme", () => ({
  useMobileNavigationTheme: () => undefined,
}));
vi.mock("../../connection/catalog", () => ({}));
vi.mock("../../persistence/imperative", () => ({}));
vi.mock("../../state/atom-registry", () => ({}));
vi.mock("../../state/entities", () => ({ useThreadShell: () => null }));
vi.mock("../../state/presentation", () => ({}));
vi.mock("../../state/shell", () => ({}));
vi.mock("../../state/threads", () => ({}));
vi.mock("../layout/workspace/WorkspaceThreadSidebar", () => ({
  WorkspaceThreadSidebar: (props: {
    drawer: { selectedThreadKey: string | null; onSelectThread: typeof ui.pick };
  }) => {
    ui.pick = props.drawer.onSelectThread;
    ui.selected = props.drawer.selectedThreadKey;
    return null;
  },
}));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => null,
  useWorkspaceTabsSelector: (read: (state: { selectedTab: string }) => unknown) =>
    read({ selectedTab: "x" }),
}));
vi.mock("../threads/thread-inspector-preview", () => ({
  InspectorContentScope: (props: { children: ReactNode }) => props.children,
}));
vi.mock("../layout/adaptive-workspace-context", async () => {
  const { createContext, use } = await import("react");
  const context = createContext({ fileInspector: { supported: false } });
  return { WorkspacePaneStateContext: context, useWorkspacePaneState: () => use(context) };
});
vi.mock("../layout/AdaptiveWorkspaceLayout", () => import("../layout/adaptive-workspace-context"));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => (detail: unknown) => ui.selectDetail(detail),
}));
// 会话正文、输入框和发送目标都由这里拿到的路由参数决定。
vi.mock("../threads/ThreadRouteScreen", async () => {
  const { useNavigation } = await import("@react-navigation/native");
  const { useOpenLinkedThread } = await import("../threads/useOpenLinkedThread");
  return {
    ThreadRouteScreen: (props: { route: { params: { threadId: string; draft?: object } } }) => {
      const shown = props.route.params.draft ? "draft" : props.route.params.threadId;
      ui.openLinked = useOpenLinkedThread();
      ui.dispatch = useNavigation().dispatch;
      useEffect(() => void ui.mounted.push(shown), []);
      return shown;
    },
  };
});
vi.mock("./splitStore.cn", () => ({
  useSplitPreference: () => ({ full: null, side: 0.5, stack: 0.5 }),
  saveSplitPreference: () => {},
  setSplitDrawerOpen: (open: boolean) => void (ui.drawerOpen = open),
}));
vi.mock("./XPanelScreen.cn", () => ({ XPanelScreen: () => null }));

// 和原生栈一样：被盖住的页面保持挂载。
function Stack(props: DefaultNavigatorOptions<ParamListBase, any, any, any, any, any>) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, props);
  return (
    <NavigationContent>
      {(state as StackNavigationState<ParamListBase>).routes.map((route) => (
        <div key={route.key}>{descriptors[route.key]!.render()}</div>
      ))}
    </NavigationContent>
  );
}
const App = createNavigatorFactory(Stack)();

const chat = (id: string) => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(id),
});

/** `inspector` 为 true 即窗口够宽、整页会话有检查器栏（iPad 横屏）。 */
async function openBrowserTab(remembered: string, inspector = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rememberWorkspaceThread(chat(remembered));
  const navigation = createNavigationContainerRef<ParamListBase>();
  const container = document.createElement("div");
  const root = createRoot(container);
  const paneState = { fileInspector: { supported: inspector } } as never;
  await act(async () =>
    root.render(
      <WorkspacePaneStateContext value={paneState}>
        <NavigationContainer
          ref={navigation}
          onStateChange={recordWorkspaceSelections}
          documentTitle={{ enabled: false }}
        >
          <App.Navigator>
            <App.Screen name="Home" component={XPanelSplit} />
            <App.Screen name="Thread">{() => null}</App.Screen>
            <App.Screen name="PullRequest">{() => null}</App.Screen>
            <App.Screen name="Issue">{() => null}</App.Screen>
            <App.Screen name="ThreadPullRequests">{() => null}</App.Screen>
          </App.Navigator>
        </NavigationContainer>
      </WorkspacePaneStateContext>,
    ),
  );
  return {
    navigation,
    body: () => container.textContent,
    /** 抽屉选中项（标题同源）、最近会话和正文。 */
    async chat() {
      await act(async () => ui.openList());
      return {
        body: container.textContent,
        selected: ui.selected,
        recent: currentWorkspaceSelections().threads?.threadId,
      };
    },
    async pick(id: string) {
      await act(async () => ui.openList());
      await act(async () => ui.pick({ environmentId: "env", id }));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("swaps the chat body on every pick from the drawer", async () => {
  using app = await openBrowserTab("a");
  await app.pick("d");
  await app.pick("e");
  expect(app.body()).toBe("e");
});

it("shows the chat of a full page opened over the browser once it is closed", async () => {
  using app = await openBrowserTab("a");
  await app.pick("d");
  await act(async () => app.navigation.dispatch(StackActions.push("Thread", chat("c"))));
  await act(async () => app.navigation.goBack());
  expect(app.body()).toBe("c");
});

it.each([
  ["portrait", false],
  ["landscape", true],
])("switches the whole pane to a chat opened from inside it (%s)", async (_, inspector) => {
  using app = await openBrowserTab("a", inspector);
  await app.pick("d");
  ui.mounted.length = 0;
  await act(async () => ui.openLinked({ environmentId: "env", threadId: "c" }));
  expect(await app.chat()).toEqual({ body: "c", selected: "env:c", recent: "c" });
  // 正文只在换好的窗格里挂一次，不在标题还是 d 的时候挂。
  expect(ui.mounted).toEqual(["c"]);
  await app.pick("d");
  expect(await app.chat()).toEqual({ body: "d", selected: "env:d", recent: "d" });
});

it("opens a new task draft from the pane as the workspace's page, not under this chat", async () => {
  using app = await openBrowserTab("a");
  await app.pick("d");
  const selectDetail = vi.fn();
  ui.selectDetail = selectDetail;
  ui.mounted.length = 0;
  const draft = { draftId: "restored" };
  await act(async () => ui.dispatch(StackActions.replace("Thread", { draft })));
  expect(selectDetail.mock.calls).toEqual([[{ name: "Thread", params: { draft } }]]);
  expect(ui.mounted).not.toContain("draft");
  expect(await app.chat()).toEqual({ body: "d", selected: "env:d", recent: "d" });
});

it.each([
  ["a pull request", "PullRequest", {}],
  ["an issue", "Issue", {}],
  ["a new task draft", "Thread", { draft: {} }],
])("closes the drawer under a page: %s", async (_, name, params) => {
  using app = await openBrowserTab("a");
  await act(async () => ui.openList());
  expect(ui.drawerOpen).toBe(true);
  await act(async () => app.navigation.dispatch(StackActions.push(name, params)));
  expect(ui.drawerOpen).toBe(false);
  await act(async () => app.navigation.goBack());
  // 抽屉开着会收起标签栏，返回后它得保持关着。
  expect(ui.drawerOpen).toBe(false);
});

it("keeps the drawer under a sheet", async () => {
  using app = await openBrowserTab("a");
  await act(async () => ui.openList());
  await act(async () => app.navigation.dispatch(StackActions.push("ThreadPullRequests")));
  expect(ui.drawerOpen).toBe(true);
  await act(async () => app.navigation.goBack());
  expect(ui.drawerOpen).toBe(true);
});
