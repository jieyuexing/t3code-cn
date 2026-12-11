import { act, memo, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

type Children = { readonly children?: ReactNode };

// 共享栏用 require 读矢量图标 xml，Node 会把它当 JS 解析；这里让 .xml 读成空模块。
vi.hoisted(() => {
  const { Module } = process.getBuiltinModule("node:module") as unknown as {
    Module: { _extensions: Record<string, (module: { exports: unknown }) => void> };
  };
  Module._extensions[".xml"] = (module) => {
    module.exports = 0;
  };
});

vi.mock("react-native", () => ({
  View: (props: Children) => <div>{props.children}</div>,
  Pressable: (props: Children) => <div>{props.children}</div>,
  Keyboard: { dismiss: () => {} },
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("@expo/ui/jetpack-compose", () => ({
  Box: () => null,
  Icon: () => null,
  IconButton: () => null,
  RNHostView: (props: Children) => <>{props.children}</>,
}));
vi.mock("@expo/ui/jetpack-compose/modifiers", () => ({ semantics: () => ({}), size: () => ({}) }));
// 共享栏用 <header>，各自画的栏用 <h1>，断言时据此区分。
vi.mock("./NativeAppBar.android", () => ({
  NativeAppBar: (props: { readonly title: ReactNode }) => <header>{props.title}</header>,
}));
vi.mock("./AndroidScreenHeader.android", () => ({
  AndroidScreenHeader: (props: { readonly title: string }) => <h1>{props.title}</h1>,
  AndroidHeaderIconButton: () => null,
}));
vi.mock("./AndroidAnchoredMenu.android", () => ({ AndroidAnchoredMenu: () => null }));
vi.mock("./ScreenHeaderButton.android", () => ({ ScreenHeaderButton: () => null }));
vi.mock("./AppText", () => ({ AppText: (props: Children) => <span>{props.children}</span> }));
vi.mock("./SearchField", () => ({ SearchField: () => null }));
vi.mock("./Button", () => ({ Button: () => null }));
vi.mock("./useControlTheme", () => ({ useControlTheme: () => ({ colors: {} }) }));
vi.mock("./useToolbarLayout", () => ({
  useToolbarLayout: () => ({ height: 48, paddingTop: 0, paddingBottom: 0 }),
}));
vi.mock("../../features/layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../features/layout/useSidebarToggle", () => ({ useSidebarToggle: () => null }));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import { AppBar } from "./AppBar.android";
import { WorkspaceAppBarScope } from "./WorkspaceAppBar.android";

const roots: Root[] = [];

function render(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(node));
  return container;
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

it("共享栏画出 tab 传来的 trailing 按钮", () => {
  const container = render(
    <WorkspaceAppBarScope>
      <AppBar title="浏览器" trailing={<button aria-label="AI" />} />
    </WorkspaceAppBarScope>,
  );

  expect(container.querySelector("header")?.textContent).toBe("浏览器");
  expect(container.querySelector('[aria-label="AI"]')).not.toBeNull();
});

it("tab 内弹层的栏不改写共享栏，关掉弹层后标题仍在", () => {
  // 真机上 React Compiler 会缓存没变的栏，弹层开关不会让它重新写入；memo 模拟这一点。
  const MainBar = memo(() => <AppBar title="浏览器" />);
  let setOpen: (open: boolean) => void = () => {};
  function Pane() {
    const [open, setOpenState] = useState(false);
    setOpen = setOpenState;
    return (
      <>
        <MainBar />
        {open ? <AppBar sheet title="标签（1/8）" /> : null}
      </>
    );
  }
  const container = render(
    <WorkspaceAppBarScope>
      <Pane />
    </WorkspaceAppBarScope>,
  );
  const sharedTitle = () => container.querySelector("header")?.textContent;

  act(() => setOpen(true));
  expect(sharedTitle()).toBe("浏览器");
  expect(container.querySelector("h1")?.textContent).toBe("标签（1/8）");

  act(() => setOpen(false));
  expect(sharedTitle()).toBe("浏览器");
});
