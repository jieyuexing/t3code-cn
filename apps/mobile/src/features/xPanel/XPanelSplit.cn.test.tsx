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
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import {
  recordWorkspaceSelections,
  rememberWorkspaceThread,
} from "../layout/workspace/workspace-selection-store";
import { XPanelSplit } from "./XPanelSplit.cn";

const ui = vi.hoisted(() => ({
  openList: () => {},
  pick: (_thread: { environmentId: string; id: string }) => {},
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
  WorkspaceThreadSidebar: (props: { drawer: { onSelectThread: typeof ui.pick } }) => {
    ui.pick = props.drawer.onSelectThread;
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
// 会话正文、输入框和发送目标都由这里拿到的路由参数决定。
vi.mock("../threads/ThreadRouteScreen", () => ({
  ThreadRouteScreen: (props: { route: { params: { threadId: string } } }) =>
    props.route.params.threadId,
}));
vi.mock("./splitStore.cn", () => ({
  useSplitPreference: () => ({ full: null, side: 0.5, stack: 0.5 }),
  saveSplitPreference: () => {},
  setSplitDrawerOpen: () => {},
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

async function openBrowserTab(remembered: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rememberWorkspaceThread(chat(remembered));
  const navigation = createNavigationContainerRef<ParamListBase>();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <NavigationContainer
        ref={navigation}
        onStateChange={recordWorkspaceSelections}
        documentTitle={{ enabled: false }}
      >
        <App.Navigator>
          <App.Screen name="Home" component={XPanelSplit} />
          <App.Screen name="Thread">{() => null}</App.Screen>
        </App.Navigator>
      </NavigationContainer>,
    ),
  );
  return {
    navigation,
    body: () => container.textContent,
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
