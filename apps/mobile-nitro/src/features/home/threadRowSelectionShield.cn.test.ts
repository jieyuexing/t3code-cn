// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the real ThreadListRow, Pressable, MenuOverlay and shield render; only native modules and app state are stood in.
// fork: 多选时点盾牌只弹说明、点别处只切换勾选。用真实的行结构渲染，再按
// nitro-ui-renderer 的命中规则（见 `touch`）投递触摸；不是真机测试。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { previewThreads } from "@t3tools/client-runtime/thread-row-preview-threads";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadTag } from "@t3tools/contracts/threadTags";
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
const shellState = await vi.hoisted(async () => {
  const [Atom, AtomRegistry] = await Promise.all([
    import("effect/reactivity/Atom"),
    import("effect/reactivity/AtomRegistry"),
  ]);
  const shells = Atom.make<readonly EnvironmentThreadShell[]>([]);
  return { Atom, shells, registry: AtomRegistry.make(), noRequests: Atom.make([]) };
});

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown, select?: (value: unknown) => unknown) => {
    const value = shellState.Atom.isAtom(atom)
      ? shellState.registry.get(atom)
      : select
        ? new Map()
        : new Map();
    return select ? select(value) : value;
  },
}));
vi.mock("../../ui/theme.ts", () => {
  const theme = new Proxy({}, { get: () => "#000000" });
  return { useTheme: () => theme };
});
vi.mock("../../ui/fonts.ts", () => ({ TABULAR_FONT: "system:tabular" }));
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
  environmentThreadShells: {
    threadShellsAtom: shellState.shells,
    visibleThreadShellsAtom: shellState.shells,
  },
  captainRequestThreadsAtom: () => shellState.noRequests,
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

import {
  covers,
  type Host,
  isCheckbox,
  nodes,
  render,
  tapOf,
  textOf,
  touch,
} from "../../testing/nitroTree.cn.ts";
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
  readonly variant?: "card" | "slim" | "folder";
  readonly mounted?: boolean;
  readonly sidebarPane?: boolean;
  readonly search?: string;
  readonly woke?: boolean;
  readonly grouped?: boolean;
  readonly customLayout?: boolean;
  readonly title?: string;
  /** 把项目图标挪到标题后面，或挪到最后一行。 */
  readonly icon?: "afterTitle" | "otherLine";
  readonly noProject?: boolean;
}

function movedIconLayout(to: "afterTitle" | "otherLine") {
  const lines = [ROW_LAYOUT.top, ROW_LAYOUT.middle, ROW_LAYOUT.bottom];
  const icon = lines.flat().find((token) => token.id === "projectIcon")!;
  const [top, middle, bottom] = lines.map((line) => line.filter((token) => token !== icon));
  const after = top!.findIndex((token) => token.id === "title") + 1;
  return to === "afterTitle"
    ? { ...ROW_LAYOUT, top: top!.toSpliced(after, 0, icon), middle: middle!, bottom: bottom! }
    : { ...ROW_LAYOUT, top: top!, middle: middle!, bottom: [...bottom!, icon] };
}

function row(
  input: RowInput,
  children: (main: EnvironmentThreadShell) => EnvironmentThreadShell[] = () => [],
) {
  const base = sample!.thread;
  const title = input.title ?? TITLE;
  const thread = {
    ...base,
    title,
    source: { ...base.source, tags: input.tags },
  } as unknown as EnvironmentThreadShell;
  shellState.registry.set(shellState.shells, [thread, ...children(thread)]);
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
        project: input.noProject === true ? null : sample!.project,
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
          input.icon !== undefined
            ? movedIconLayout(input.icon)
            : input.customLayout === true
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
  // 只取行外框里面的节点：外框（含组间距）上的点就是它里面内容上的点。
  const frame = input.grouped === true ? root.children[0]!.children[0]! : root.children[0]!;
  const all = () => nodes(frame).slice(1);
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
    title: () => all().findLast((node) => node.type !== "#text" && textOf(node) === title)!,
    checkbox: () => all().find(isCheckbox)!,
    menuButtons: () => all().filter((node) => node.type === "MenuButton"),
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

const PLATFORMS = ["ios", "android"] as const;
const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 };

function tapped(target: Host, os: (typeof PLATFORMS)[number] = "ios") {
  vi.clearAllMocks();
  touch(target, os);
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
  shellState.registry.set(shellState.shells, []);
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
  ["文件夹内的行", { variant: "folder" }],
  ["没有项目的行", { noProject: true }],
  ["展开侧栏、单字标题", { sidebarPane: true, title: "i" }],
  ["图标在标题之后", { icon: "afterTitle" }],
  ["图标在另一行", { icon: "otherLine" }],
  ["展开侧栏、单字标题、图标在标题之后", { sidebarPane: true, title: "i", icon: "afterTitle" }],
  ["展开侧栏、单字标题、图标在另一行", { sidebarPane: true, title: "i", icon: "otherLine" }],
];

describe.each(SHAPES)("多选中的受保护行：%s", (_name, shape) => {
  const protectedRow = (multiSelected = false) =>
    row({ tags: ["cn:company"], selectionMode: true, multiSelected, ...shape });

  it("读屏按钮在勾选框里，跟着它走，没有盖住盾牌的行级层", () => {
    const view = protectedRow();
    expect(view.menuButtons()).toHaveLength(1);
    // 按钮和勾选框同在一个与勾选框等大、没有边框的容器里，铺满它即正好盖住整个勾选框。
    const button = view.menuButtons()[0]!;
    const { width, height } = view.checkbox().props.layout;
    expect(button.parent!.children).toEqual([view.checkbox(), button]);
    expect(button.parent!.props.layout).toEqual({ width, height });
    expect(button.props.layout).toEqual(FILL);
    // 重现确实成立：只有挪过图标的布局里，勾选框排在标题之后。
    const order = view.all();
    expect(order.indexOf(view.checkbox()) > order.indexOf(view.title())).toBe(
      shape.icon !== undefined,
    );
    for (let node = view.shield(); node.parent !== null; node = node.parent) {
      const later = node.parent.children.slice(node.parent.children.indexOf(node) + 1);
      expect(later.filter((sibling) => sibling.type === "MenuButton" || covers(sibling))).toEqual(
        [],
      );
    }
  });

  it("点盾牌只弹说明，不改勾选、不打开", () => {
    for (const multiSelected of [false, true]) {
      for (const os of PLATFORMS) {
        expect(tapped(protectedRow(multiSelected).shield(), os)).toEqual(NOTE_ONLY);
        expect(spies.alert).toHaveBeenCalledWith(PROTECTED, DETAIL);
      }
    }
  });

  it("点勾选框和里面的读屏按钮只切换一次", () => {
    for (const multiSelected of [false, true]) {
      const view = protectedRow(multiSelected);
      for (const node of nodes(view.menuButtons()[0]!.parent!)) {
        for (const os of PLATFORMS) {
          expect([node.type, os, tapped(node, os)]).toEqual([node.type, os, TOGGLE_ONLY]);
        }
      }
    }
  });

  it("点标题和其余任何区域都只切换一次勾选", () => {
    spies.pressure = { title: "Low on memory", detail: "Using a lot" };
    spies.pr = PR;
    const view = protectedRow();
    // 行里原有的按钮都得在场，这一项才说明问题。
    const names = view.all().map((node) => node.props.name);
    expect(names).toContain("exclamationmark.triangle");
    // 紧凑行和文件夹内的行本来就不画 PR 徽标。
    if (shape.variant === undefined || shape.variant === "card") expect(names).toContain(PR.icon);
    const inShield = new Set(nodes(view.badge()!));
    expect(tapped(view.title())).toEqual(TOGGLE_ONLY);
    const others = view.all().filter((node) => node.type !== "#text" && !inShield.has(node));
    expect(others.length).toBeGreaterThan(6);
    for (const node of others) {
      for (const os of PLATFORMS) {
        expect([node.type, node.props.name, os, tapped(node, os)]).toEqual([
          node.type,
          node.props.name,
          os,
          TOGGLE_ONLY,
        ]);
      }
    }
  });

  it("读屏的勾选按钮带整行的名称，盾牌另有自己的名称", () => {
    const view = protectedRow(true);
    const button = view.menuButtons()[0]!;
    expect(button.props.accessibilityTitle).toContain(shape.title ?? TITLE);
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
    expect(view.menuButtons()).toHaveLength(1);
    // 行级遮罩照旧：和禁用触摸的行内容并排，铺满整行。
    const button = view.menuButtons()[0]!;
    expect(button.parent!.children[0]!.props.isUserInteractionEnabled).toBe(false);
    expect(button.parent!.children.some(isCheckbox)).toBe(false);
    expect(button.props.layout).toEqual(FILL);
    for (const node of view.all().filter((node) => node.type !== "#text")) {
      for (const os of PLATFORMS) expect(tapped(node, os)).toEqual(TOGGLE_ONLY);
    }
  });
});

it("renders protected delegated progress with a generic title", () => {
  const view = row({ selectionMode: false }, (main) => [
    {
      ...main,
      id: ThreadId.make("delegated-approval"),
      title: "Private payroll migration",
      delegatedFrom: { environmentId: main.environmentId, threadId: main.id, title: main.title },
      hasPendingApprovals: true,
      source: { ...main.source, tags: [ThreadTag.make("cn:company")] },
    },
  ]);
  const labels = view.all().map(textOf);
  expect(labels).toContain("Waiting for approval: Subagent");
  expect(labels.some((label) => label.includes("Private payroll"))).toBe(false);
});
