// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the real TreeRow and its shared body render; only React Native and native wrappers are stood in.
// fork: 标题旁的附加标记（公司盾牌）：按它不打开行，读屏另有动作。
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type Action = { readonly name: string; readonly label?: string };
type Props = {
  readonly children?: ReactNode;
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly accessibilityActions?: ReadonlyArray<Action>;
  readonly onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
};

const seen = vi.hoisted(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return { rows: [] as unknown[] };
});

// React Native gives a touch to the innermost pressable alone, so a press never bubbles.
const Dom = vi.hoisted(
  () =>
    function Dom(props: Props) {
      if (props.accessibilityActions) seen.rows.push(props);
      return props.onPress ? (
        <div
          role="button"
          aria-label={props.accessibilityLabel}
          onClick={(event) => {
            event.stopPropagation();
            props.onPress?.();
          }}
        >
          {props.children}
        </div>
      ) : (
        <div>{props.children}</div>
      );
    },
);

vi.mock("react-native", () => ({
  Pressable: Dom,
  View: Dom,
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
}));
vi.mock("./RowPressable", () => ({ RowPressable: Dom }));
vi.mock("./AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./Menu", () => ({ Menu: ({ children }: { children?: ReactNode }) => <>{children}</> }));
vi.mock("./useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ buttonSize: 48 }),
}));

import { TreeRow as AndroidTreeRow } from "./TreeRow.android";
import { TreeRow as IosTreeRow } from "./TreeRow";

describe.each([
  ["iOS", IosTreeRow],
  ["Android", AndroidTreeRow],
])("%s TreeRow 标题附加标记", (_name, TreeRow) => {
  function render(marked: boolean, onOpen: (() => void) | undefined) {
    seen.rows.length = 0;
    const open = vi.fn();
    const note = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() =>
      root.render(
        <TreeRow
          level={0}
          leading={null}
          title="Child thread"
          onPress={onOpen === undefined ? undefined : open}
          titleAccessory={
            marked
              ? {
                  element: (
                    <Dom accessibilityLabel="shield" onPress={note}>
                      盾
                    </Dom>
                  ),
                  accessibilityLabel: "Company data protection is on",
                  onPress: note,
                }
              : null
          }
        />,
      ),
    );
    return { container, open, note, unmount: () => act(() => root.unmount()) };
  }

  it("按标记只出说明，按标题才打开", () => {
    const view = render(true, () => {});
    act(() => view.container.querySelector<HTMLElement>('[aria-label="shield"]')!.click());
    expect([view.note.mock.calls.length, view.open.mock.calls.length]).toEqual([1, 0]);
    const title = [...view.container.querySelectorAll("span")].find(
      (node) => node.textContent === "Child thread",
    )!;
    act(() => title.click());
    expect([view.note.mock.calls.length, view.open.mock.calls.length]).toEqual([1, 1]);
    view.unmount();
  });

  it.each([
    ["可打开的行", () => {}],
    ["不可打开的行", undefined],
  ])("%s把说明作为读屏动作", (_case, onOpen) => {
    const view = render(true, onOpen);
    const row = seen.rows.at(-1) as Props;
    expect(row.accessibilityActions).toContainEqual({
      name: "accessory",
      label: "Company data protection is on",
    });
    act(() => row.onAccessibilityAction!({ nativeEvent: { actionName: "accessory" } }));
    expect([view.note.mock.calls.length, view.open.mock.calls.length]).toEqual([1, 0]);
    view.unmount();
  });

  it("没有标记时不加动作和元素", () => {
    const view = render(false, () => {});
    expect(view.container.querySelector('[aria-label="shield"]')).toBeNull();
    expect(
      seen.rows.flatMap((row) => (row as Props).accessibilityActions ?? []).map((a) => a.name),
    ).not.toContain("accessory");
    view.unmount();
  });
});
