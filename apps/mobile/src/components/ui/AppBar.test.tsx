import { act, createContext, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const header = vi.hoisted(() => ({ options: {} as Record<string, unknown> }));
const shell = vi.hoisted(() => ({
  split: false,
  tabs: null as null | { selectedTab: string; settingsOpen: boolean },
}));

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => props.children,
}));
vi.mock("gt-react-native", () => ({
  msg: () => () => "",
  useGT: () => (text: unknown) => String(text),
  useLocale: () => "en",
  useMessages: () => (message: string) => message,
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext(undefined),
}));
// Like React Navigation's setOptions, each write merges over the screen's earlier options.
vi.mock("../../native/StackHeader", () => ({
  NativeStackScreenOptions: (props: { readonly options: Record<string, unknown> }) => {
    header.options = { ...header.options, ...props.options };
    return null;
  },
  useScreenOptionsWriter: () => null,
}));
vi.mock("./Toolbar", () => {
  const Toolbar = () => null;
  return { Toolbar: Object.assign(Toolbar, { Button: () => null, Custom: () => null }) };
});
vi.mock("./AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("./nativeHeaderMenu.ios", () => ({ createNativeHeaderMenu: () => null }));
vi.mock("./ScreenHeaderButton", () => ({ ScreenHeaderButton: () => null }));
vi.mock("./useControlTheme", () => ({ useControlTheme: () => ({ colors: {} }) }));
vi.mock("../../native/NativeWorkspaceColumns", () => ({
  useNativeWorkspaceColumnsSupported: () => false,
}));
vi.mock("../../native/native-layout-metrics", () => ({ useDeviceType: () => "phone" }));
vi.mock("../../native/use-native-mail-search-toolbar", () => ({
  useNativeMailSearchToolbar: () => false,
}));
vi.mock("../../features/layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: shell.split } }),
}));
vi.mock("../../features/layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => shell.tabs,
  useWorkspaceTabsSelector: (select: (state: { selectedTab: string }) => unknown) =>
    shell.tabs ? select(shell.tabs) : undefined,
}));
vi.mock("../../features/layout/useSidebarToggle", () => ({ useSidebarToggle: () => null }));
vi.mock("../../features/layout/inspector-bar-store", () => ({
  InspectorCloseContext: createContext(null),
}));
vi.mock("../../features/layout/native-mail-search-toolbar", () => ({
  createNativeMailSearchToolbarItem: () => null,
  NATIVE_MAIL_SEARCH_TOOLBAR_SUPPORTED: false,
}));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import { NavigationContext, NavigationRouteContext } from "@react-navigation/native";

import { AppBar } from "./AppBar";

let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  header.options = {};
  shell.split = false;
  shell.tabs = null;
});

it("turns swipe-back on again when a guarded form has nothing left to lose", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const appBarRoot = createRoot(document.createElement("div"));
  root = appBarRoot;
  const render = (guardBack: boolean) =>
    act(() =>
      appBarRoot.render(<AppBar title="Edit task" onBack={() => {}} guardBack={guardBack} />),
    );

  render(true);
  expect(header.options).toMatchObject({ gestureEnabled: false, headerBackVisible: false });

  render(false);
  expect(header.options).toMatchObject({ gestureEnabled: true, headerBackVisible: true });
});

it.each([
  ["a page tab", "x", false, "Home", true],
  ["another page tab", "usage", false, "Home", true],
  ["a list tab", "threads", false, "Home", false],
  ["Settings over a page tab", "x", true, "Home", false],
  ["no tab context", null, false, "Home", false],
  ["a thread over a thread on a list tab", "threads", false, "Thread", true],
])("offers Back in a split view only without a list beside: %s", (_, tab, open, below, back) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  shell.split = true;
  shell.tabs = tab === null ? null : { selectedTab: tab, settingsOpen: open };
  const navigation = {
    addListener: () => () => {},
    canGoBack: () => true,
    getState: () => ({
      routes: [
        { key: "below", name: below },
        { key: "thread", name: "Thread" },
      ],
    }),
  } as never;
  const appBarRoot = createRoot(document.createElement("div"));
  root = appBarRoot;
  act(() =>
    appBarRoot.render(
      <NavigationContext value={navigation}>
        <NavigationRouteContext value={{ key: "thread", name: "Thread" }}>
          <AppBar title="Thread" onBackToList={() => {}} />
        </NavigationRouteContext>
      </NavigationContext>,
    ),
  );
  expect(header.options).toMatchObject({ headerBackVisible: back });
});
