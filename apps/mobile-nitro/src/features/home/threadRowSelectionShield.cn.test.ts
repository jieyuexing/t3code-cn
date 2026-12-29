// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the real ThreadListRow, Pressable, MenuOverlay and shield render; only native modules and app state are stood in.
// fork: 多选时点盾牌只弹说明、点别处只切换勾选。用真实的行结构渲染，再按
// nitro-ui-renderer 的命中规则（见 `touch`）投递触摸；不是真机测试。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { previewThreads } from "@t3tools/client-runtime/thread-row-preview-threads";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const spies = vi.hoisted(() => ({
  alert: vi.fn(),
  toggle: vi.fn(),
  open: vi.fn(),
  push: vi.fn(),
  pressure: null as null | { title: string; detail: string },
  pr: null as null | object,
}));

vi.mock("nitro-ui-renderer", () => ({
  View: "View",
  Text: "Text",
  Image: "Image",
  registerView: (name: string) => name,
  viewPropsSetters: {},
  GestureRecognizerState: { Began: 1, Ended: 2, Cancelled: 3, Failed: 4 },
  TapGestureRecognizer: class {
    readonly kind = "tap";
    isEnabled = true;
    onTap?: () => void;
  },
  LongPressGestureRecognizer: class {
    readonly kind = "longPress";
    isEnabled = true;
    minimumPressDuration = 0;
    onLongPress?: () => void;
  },
}));
vi.mock("app-t3uikit", () => ({
  MenuButton: vi.fn(),
  SwipeActionsView: vi.fn(),
  ContextMenuView: vi.fn(),
}));
vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
vi.mock("nitro-ui-navigation", () => ({
  useNavigation: () => ({ push: spies.push }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (_atom: unknown, select?: (value: unknown) => unknown) =>
    select ? select(new Map()) : new Map(),
}));
vi.mock("../../ui/theme.ts", () => {
  const theme = new Proxy({}, { get: () => "#000000" });
  return { useTheme: () => theme };
});
vi.mock("../../ui/typography.ts", () => ({
  rem: (value: number) => value,
  useTextRoles: () => () => 17,
}));
vi.mock("../../ui/Icon.tsx", () => ({ Icon: "Icon", preloadIcons: () => {} }));
vi.mock("../../ui/ProjectFavicon.tsx", () => ({ ProjectFavicon: "ProjectFavicon" }));
vi.mock("../../ui/uikit.ts", () => ({
  alert: spies.alert,
  chooseOption: vi.fn(),
  copyText: vi.fn(),
}));
vi.mock("../../i18n/messages.ts", async () => {
  const { m } = await import("gt-i18n");
  return { m, useMessages: () => m, currentLocale: () => "en" };
});
vi.mock("../../navigation/splitView.ts", () => ({
  useSplitRole: () => null,
  selectSplitDetail: spies.open,
}));
vi.mock("../../lib/useSecondClock.ts", () => ({ useSecondClock: () => 0 }));
vi.mock("../../state/newChat.ts", () => ({ beginNewChat: vi.fn(), updateNewChat: vi.fn() }));
vi.mock("../../state/peerLinks.ts", () => ({ threadHandoffEnvironment: {} }));
vi.mock("../../state/projects.ts", () => ({ projectEnvironment: {} }));
vi.mock("../../state/preferences.ts", () => ({ preferencesAtom: {} }));
vi.mock("../../state/preferences.logic.ts", () => ({
  resolveLeadTitleWeight: () => "medium",
}));
vi.mock("../../state/registry.ts", () => ({ appAtomRegistry: { get: () => new Map() } }));
vi.mock("../../state/server.ts", () => ({ serverEnvironment: {} }));
vi.mock("../../state/threadList.ts", () => ({
  environmentServerConfigsAtom: {},
  useNowAfter: () => 0,
}));
vi.mock("../../state/threads.ts", () => ({
  environmentThreadShells: {},
  warmThread: () => () => {},
}));
vi.mock("../../state/environments.ts", () => ({ environmentPresentations: {} }));
vi.mock("../thread/ThreadHostPressureIcon.tsx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useThreadHostPressureNote: () => spies.pressure,
}));
vi.mock("../keyboard/ThreadJumpHintBadge.tsx", () => ({ ThreadJumpHintBadge: () => null }));
vi.mock("../modelPicker/ProviderIcon.tsx", () => ({
  ProviderIcon: () => null,
  ProviderInstanceIcon: () => null,
}));
vi.mock("../research/nitroResearch.cn", () => ({
  readResearchMenu: () => [],
  researchActions: { run: vi.fn() },
}));
vi.mock("./ThreadGroupEditSheet.tsx", () => ({ ThreadGroupTint: () => null }));
vi.mock("./threadPrBadge.ts", () => ({ threadPrBadge: () => spies.pr }));
vi.mock("./threadListActions.ts", () => ({ acknowledgeWoke: vi.fn() }));
vi.mock("./threadGroupActions.ts", () => ({ supportsGroupLead: () => false }));
vi.mock("./threadSearchHistory.ts", () => ({ rememberActiveThreadSearch: () => {} }));

import { type Host, nodes, render, tapOf, textOf, touch } from "../../testing/nitroTree.cn.ts";
import { ThreadListRow } from "./ThreadListRow.tsx";

const [sample] = previewThreads({
  environmentId: EnvironmentId.make("env-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse("2026-12-29T12:00:00.000Z"),
  random: null,
});
const ROW_LAYOUT = resolveSidebarRowLayout(MOBILE_DEFAULT_STORED_LAYOUT);
const PROTECTED = "Company data protection is on";
const DETAIL = "Dispatching this thread to models and devices is restricted.";
const TITLE = "Protected release notes";

interface RowInput {
  readonly tags?: ReadonlyArray<string>;
  readonly selectionMode: boolean;
  readonly multiSelected?: boolean;
  readonly variant?: "card" | "slim";
  readonly mounted?: boolean;
  readonly sidebarPane?: boolean;
  readonly search?: string;
  readonly woke?: boolean;
  readonly grouped?: boolean;
  readonly customLayout?: boolean;
}

function row(input: RowInput) {
  const base = sample!.thread;
  const thread = {
    ...base,
    title: TITLE,
    source: { ...base.source, tags: input.tags },
  } as unknown as EnvironmentThreadShell;
  const root = render(
    createElement(ThreadListRow, {
      item: {
        item: {
          thread,
          variant: input.variant ?? "card",
          snoozed: false,
          wokeAt: input.woke === true ? "2026-12-29T11:00:00.000Z" : null,
          pinned: false,
          ...(input.mounted === true ? { mountedUnder: { title: "Lead" } } : {}),
          // 组内行隐藏全组相同的字段；这里沿用整套行布局，即各字段都不相同。
          ...(input.grouped === true ? { outline: { differences: { layout: ROW_LAYOUT } } } : {}),
        },
        timeLabel: "3m",
        hasQueuedMessages: false,
        canMoveUp: false,
        canMoveDown: false,
        showTrailingDivider: false,
      },
      context: {
        project: sample!.project,
        projectDisplayName: sample!.project.title,
        projectIconFallbacks: undefined,
        canOperate: true,
        operateDenied: false,
        environmentLabel: "Studio",
        machine: undefined,
        providers: [],
        providerInstance: null,
        settlementSupported: false,
        snoozeSupported: false,
        snoozePresets: undefined,
        pinningSupported: false,
        autoSettleOptOutSupported: false,
        titleRegenerationSupported: false,
        reorderSupported: false,
        searchMatch: undefined,
        searchQuery: "",
        titleQuery: input.search ?? "",
        rowLayout:
          input.customLayout === true
            ? { ...ROW_LAYOUT, bottom: ROW_LAYOUT.bottom.toReversed() }
            : ROW_LAYOUT,
        threadSwipes: {},
        selected: false,
        selectionMode: input.selectionMode,
        multiSelected: input.multiSelected ?? false,
        onStartMultiSelect: vi.fn(),
        onToggleMultiSelect: spies.toggle,
        sidebarPane: input.sidebarPane ?? false,
      },
    } as never),
  );
  // 多选时只取行外框里面的节点：外框（含组间距）上的点就是它里面内容上的点。
  const frame = () =>
    nodes(root).find((node) => node.children.some((child) => child.type === "MenuButton")) ?? root;
  const all = () => nodes(frame()).slice(1);
  const badge = () =>
    // 前序遍历里最后一个即最内层；整行本身也可能是一个包着盾牌的按压目标。
    all().findLast(
      (node) => tapOf(node) !== undefined && nodes(node).some((x) => x.props.name === ICON),
    );
  return {
    all,
    badge,
    /** 盾牌本身和它里面的东西。 */
    shield: () => all().find((node) => node.props.name === ICON)!,
    title: () => all().findLast((node) => node.type !== "#text" && textOf(node) === TITLE)!,
    menuButton: () => all().find((node) => node.type === "MenuButton"),
  };
}

const ICON = "checkmark.shield";
const counts = () => ({
  alert: spies.alert.mock.calls.length,
  toggle: spies.toggle.mock.calls.length,
  open: spies.open.mock.calls.length,
  push: spies.push.mock.calls.length,
});
const NOTE_ONLY = { alert: 1, toggle: 0, open: 0, push: 0 };
const TOGGLE_ONLY = { alert: 0, toggle: 1, open: 0, push: 0 };

function tapped(target: Host) {
  vi.clearAllMocks();
  touch(target);
  return counts();
}

const PR = {
  icon: "arrow.triangle.pull",
  label: "42",
  state: "open",
  isDraft: false,
  opensList: false,
  host: "example.invalid",
  repository: "demo/demo",
  number: 42,
  title: "Demo",
};

beforeEach(() => {
  vi.clearAllMocks();
  spies.pressure = null;
  spies.pr = null;
});

const SHAPES: ReadonlyArray<[string, Partial<RowInput>]> = [
  ["卡片行", {}],
  ["紧凑行", { variant: "slim" }],
  ["挂载子行", { mounted: true }],
  ["侧栏行", { sidebarPane: true }],
  ["搜索高亮标题", { search: "release" }],
  ["睡眠唤醒状态", { woke: true }],
  ["分组行", { grouped: true }],
  ["自定义行布局", { customLayout: true }],
];

describe.each(SHAPES)("多选中的受保护行：%s", (_name, shape) => {
  const protectedRow = (multiSelected = false) =>
    row({ tags: ["cn:company"], selectionMode: true, multiSelected, ...shape });

  it("点盾牌只弹说明，不改勾选、不打开", () => {
    for (const multiSelected of [false, true]) {
      expect(tapped(protectedRow(multiSelected).shield())).toEqual(NOTE_ONLY);
      expect(spies.alert).toHaveBeenCalledWith(PROTECTED, DETAIL);
    }
  });

  it("点标题和其余任何区域都只切换一次勾选", () => {
    spies.pressure = { title: "Low on memory", detail: "Using a lot" };
    spies.pr = PR;
    const view = protectedRow();
    // 行里原有的按钮都得在场，这一项才说明问题。
    const names = view.all().map((node) => node.props.name);
    expect(names).toContain("exclamationmark.triangle");
    // 紧凑行本来就不画 PR 徽标。
    if (shape.variant !== "slim") expect(names).toContain(PR.icon);
    const inShield = new Set(nodes(view.badge()!));
    expect(tapped(view.title())).toEqual(TOGGLE_ONLY);
    const others = view.all().filter((node) => node.type !== "#text" && !inShield.has(node));
    expect(others.length).toBeGreaterThan(6);
    for (const node of others) {
      expect([node.type, node.props.name, tapped(node)]).toEqual([
        node.type,
        node.props.name,
        TOGGLE_ONLY,
      ]);
    }
  });

  it("读屏仍有整行的勾选按钮，盾牌另有自己的名称", () => {
    const view = protectedRow(true);
    const button = view.menuButton()!;
    expect(button.props.accessibilityTitle).toContain(TITLE);
    expect(button.props.accessibilityTitle).toContain(`${PROTECTED} · ${DETAIL}`);
    expect(button.props.accessibilityTitle).toContain("(selected)");
    button.onPress?.();
    expect(counts()).toEqual(TOGGLE_ONLY);
    expect(
      view.badge()!.children.some((node) => nodes(node).some((x) => x.props.text === PROTECTED)),
    ).toBe(true);
  });
});

describe("非多选的受保护行", () => {
  it.each(SHAPES)("%s：点盾牌只弹说明，点标题只打开", (_name, shape) => {
    const view = row({ tags: ["cn:company"], selectionMode: false, ...shape });
    expect(tapped(view.shield())).toEqual(NOTE_ONLY);
    expect(tapped(view.title())).toEqual({ alert: 0, toggle: 0, open: 1, push: 0 });
  });
});

describe("多选中的普通行", () => {
  it("没有盾牌，整行仍由一个铺满的勾选按钮接管", () => {
    spies.pressure = { title: "Low on memory", detail: "Using a lot" };
    const view = row({ selectionMode: true });
    expect(view.badge()).toBeUndefined();
    expect(view.menuButton()!.props.layout).toEqual({
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
    });
    for (const node of view.all().filter((node) => node.type !== "#text")) {
      expect(tapped(node)).toEqual(TOGGLE_ONLY);
    }
  });
});
