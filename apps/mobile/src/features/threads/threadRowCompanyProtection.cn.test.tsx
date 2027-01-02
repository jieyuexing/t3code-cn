// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the point is what the real list row renders and which press reaches which handler; only native modules are stood in.
// fork: 列表行的公司资料保护盾牌。渲染真实的 ThreadListRow，只替换原生模块。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { previewThreads } from "@t3tools/client-runtime/thread-row-preview-threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const spies = vi.hoisted(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return { alert: vi.fn(), menuIds: [] as string[] };
});

type PressableProps = {
  readonly children?: ReactNode;
  readonly accessibilityLabel?: string;
  readonly accessibilityActions?: ReadonlyArray<{ readonly name: string }>;
  readonly onPress?: (event: unknown) => void;
};

// React Native gives a touch to the innermost pressable alone, so a press never bubbles.
const DomPressable = vi.hoisted(
  () =>
    function DomPressable(props: PressableProps) {
      return (
        <div
          role="button"
          aria-label={props.accessibilityLabel}
          data-actions={props.accessibilityActions?.map((action) => action.name).join(" ")}
          onClick={(event) => {
            event.stopPropagation();
            props.onPress?.({ nativeEvent: { pageX: 0 } });
          }}
        >
          {typeof props.children === "function" ? null : props.children}
        </div>
      );
    },
);

vi.mock("react-native", () => ({
  Platform: { OS: "ios", isPad: false, select: (options: { ios?: unknown }) => options.ios },
  Pressable: DomPressable,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: { push: vi.fn() },
  useNavigation: () => ({ dispatch: vi.fn() }),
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
        : [];
    return select ? select(value) : value;
  },
}));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: DomPressable }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <i data-symbol={name} />,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: spies.alert }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    children,
  }: {
    actions: ReadonlyArray<{ id?: string; subactions?: ReadonlyArray<{ id?: string }> }>;
    children?: ReactNode;
  }) => {
    spies.menuIds = actions
      .flatMap((action) => [action, ...(action.subactions ?? [])])
      .map((action) => action.id ?? "");
    return <>{children}</>;
  },
}));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
}));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: () => null,
  ProviderInstanceIcon: () => null,
  providerInstanceNameLabel: () => null,
}));
vi.mock("../../components/ui/useControlTheme", () => ({ useControlTheme: () => ({}) }));
vi.mock("../../lib/clock", () => ({ useNowAfter: () => 0 }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("../../lib/copyThreadReference", () => ({ copyThreadReference: vi.fn() }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../../lib/mobileTheme", () => ({
  flattenThemeColor: () => "#000000",
  themeColorWithAlpha: () => "#000000",
}));
vi.mock("./thread-list-row-appearance", () => ({
  THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME: "",
  THREAD_LIST_GROUP_INSETS: {},
  THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY: { idle: 0.2, active: 0.4 },
  THREAD_LIST_ROW_CONTENT_CLASS_NAME: "",
  THREAD_LIST_ROW_DIVIDERS: true,
  THREAD_LIST_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME: "",
  THREAD_LIST_SIDEBAR_ROW_STYLE: {},
  selectedThreadRowColors: {},
  getThreadListNewBranchMenuTitle: () => "",
  getThreadListRowAppearance: () => ({}),
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { set: vi.fn() } }));
vi.mock("../../state/launch-fresh", () => ({ useLaunchFresh: () => true }));
vi.mock("./threadCaptainActions", () => ({
  moveThreadToCaptain: vi.fn(),
  setThreadCaptain: vi.fn(),
}));
vi.mock("../../state/thread-order", () => ({ threadArrangementOpenAtom: {} }));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: {
    threadShellsAtom: shellState.shells,
    visibleThreadShellsAtom: shellState.shells,
    listedCaptainsAtom: {},
  },
  captainRequestThreadsAtom: () => shellState.noRequests,
  staleThreadRowEnvironmentIdsAtom: {},
  threadEnvironment: { pendingSyncAtom: () => ({}), visit: {}, markUnread: {} },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/pending-new-tasks-model", () => ({
  pendingDraftBranchNeedsRefs: () => false,
  resolvePendingDraftBranch: () => null,
}));
vi.mock("../../state/queries", () => ({ useBranches: () => ({}) }));
vi.mock("../../state/thread-pr-presentation", () => ({
  presentThreadLinkedPullRequests: () => null,
  resolveThreadPrBadgeAction: () => ({ accessibilityLabel: "" }),
}));
vi.mock("../../state/use-thread-pr", () => ({ useThreadPr: () => null }));
vi.mock("../research/mobileResearch.cn", () => ({
  researchActions: {},
  researchRolesAtom: {},
}));
vi.mock("../home/swipe-row-activation", () => ({ useSwipeRowDormant: () => false }));
vi.mock("../home/thread-swipe-actions", () => ({
  ThreadSwipeable: ({ children }: { children: (close: () => void) => ReactNode }) => (
    <>{children(() => {})}</>
  ),
}));
vi.mock("../settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({ fontSize: 16, lineHeight: 23 }),
}));
vi.mock("../keyboard/ThreadJumpHintBadge", () => ({ ThreadJumpHintBadge: () => null }));
vi.mock("../pull-requests/pullRequestGlyphs", () => ({ PullRequestGlyph: {} }));
vi.mock("../pull-requests/pullRequestStatus", () => ({
  pullRequestStatus: () => ({ icon: "" }),
}));
vi.mock("./CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("./ThreadGroupEditSheet", () => ({
  ThreadGroupIcon: () => null,
  ThreadGroupTint: () => null,
}));
vi.mock("./ThreadHostPressureIcon", () => ({
  ThreadHostPressureIcon: () => null,
  showThreadHostPressureNote: vi.fn(),
  useThreadHostPressureNote: () => null,
}));
vi.mock("./queued-message-icon", () => ({ QueuedMessageIcon: () => null }));
vi.mock("./thread-search-match", () => ({ ThreadSearchMatchExcerpt: () => null }));
vi.mock("./turnThreadIntoProject", () => ({
  canTurnThreadIntoProject: () => false,
  turnThreadIntoProject: vi.fn(),
}));
vi.mock("./threadGroupActions", () => ({
  addThreadToNewGroup: vi.fn(),
  addThreadToNewSubgroup: vi.fn(),
  joinThreadGroup: vi.fn(),
  removeThreadFromGroup: vi.fn(),
  setThreadGroupLead: vi.fn(),
  supportsGroupLead: () => false,
  runThreadGroupHeadingAction: vi.fn(),
  ungroupThreadGroup: vi.fn(),
}));
vi.mock("./use-new-task-project-defaults", () => ({ useNewTaskProjectDefaults: () => ({}) }));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));
vi.mock("./useThreadWorkspace", () => ({ useCanMoveThreadWorkspace: () => false }));

import { ThreadListRow } from "./thread-list-items";

const PROTECTED = "Company data protection is on";
const ROW_LAYOUT = resolveSidebarRowLayout(MOBILE_DEFAULT_STORED_LAYOUT);

const [sample] = previewThreads({
  environmentId: EnvironmentId.make("env-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse("2026-12-29T12:00:00.000Z"),
  random: null,
});

function threadWith(tags: ReadonlyArray<string> | undefined, group?: string) {
  const thread = sample!.thread;
  const grouping = group === undefined ? {} : { group: { id: group, name: group } };
  return {
    ...thread,
    ...grouping,
    source: { ...thread.source, ...grouping, tags },
  } as unknown as EnvironmentThreadShell;
}

function renderRow(input: {
  readonly thread: EnvironmentThreadShell;
  readonly variant?: "card" | "slim";
  readonly canOperate?: boolean;
}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onSelectThread = vi.fn();
  const noop = vi.fn();
  act(() =>
    root.render(
      <ThreadListRow
        thread={input.thread}
        variant={input.variant ?? "card"}
        wokeAt={null}
        timeLabel="12-29 3m"
        snoozePresetMinute={undefined}
        resolvedSnoozePresets={undefined}
        project={sample!.project}
        projectDisplayName={sample!.project.title}
        projectIconFallbacks={undefined}
        providers={[]}
        providerInstance={null}
        environmentLabel={null}
        rowLayout={ROW_LAYOUT}
        onSelectThread={onSelectThread}
        onOpenThreadPullRequests={noop}
        onDeleteThread={noop}
        onNewThreadOnBranch={noop}
        onRenameThread={noop}
        onRegenerateThreadTitle={noop}
        onSettleThread={vi.fn(async () => true)}
        onSnoozeThread={noop}
        onUnsnoozeThread={noop}
        onUnsettleThread={noop}
        onArchiveThread={noop}
        onPinThread={noop}
        onUnpinThread={noop}
        onSetThreadAutoSettle={noop}
        settlementSupported={false}
        snoozeSupported={false}
        snoozePresets={undefined}
        pinningSupported={false}
        autoSettleOptOutSupported={false}
        titleRegenerationSupported={false}
        canOperateThread={input.canOperate ?? false}
        triageOnly={false}
        canShareWithGuest={false}
        canMoveThreads={false}
        onSwipeableWillOpen={noop}
        onSwipeableClose={noop}
      />,
    ),
  );
  const shield = () => container.querySelector<HTMLElement>(`[aria-label="${PROTECTED}"]`);
  return {
    container,
    onSelectThread,
    shield,
    row: () => container.querySelector<HTMLElement>('[role="button"]')!,
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

beforeEach(() => {
  shellState.registry.set(shellState.shells, []);
  spies.alert.mockClear();
  spies.menuIds = [];
});

describe.each(["card", "slim"] as const)("%s thread row company protection", (variant) => {
  it.each([
    [["cn:company"]],
    [["ETECH"]],
    [[" eTech "]],
    [["cn:auto:etech"]],
    [["cn:auto-visible:etech"]],
    [["ETECH", "cn:auto:etech", "cn:company", "紧急"]],
  ])("shows the shield for %j", (tags) => {
    using view = renderRow({ thread: threadWith(tags), variant });
    expect(view.shield()?.querySelector('[data-symbol="checkmark.shield"]')).toBeTruthy();
    expect(view.row().getAttribute("aria-label")).toContain(PROTECTED);
    expect(view.row().dataset.actions).toContain("companyProtection");
    // The shield adds no text: title, status, date and project read as on an ordinary row.
    using ordinary = renderRow({ thread: threadWith([]), variant });
    expect(view.container.textContent).toBe(ordinary.container.textContent);
  });

  it.each([
    [undefined],
    [[]],
    [["紧急"]],
    [["cn:untag:etech"]],
    [["cn:research:abc"]],
    [["ETECH-1"]],
  ])("adds nothing for %j", (tags) => {
    using view = renderRow({ thread: threadWith(tags), variant });
    expect(view.shield()).toBeNull();
    expect(view.container.querySelector('[data-symbol="checkmark.shield"]')).toBeNull();
    expect(view.row().getAttribute("aria-label")).not.toContain(PROTECTED);
    expect(view.row().dataset.actions ?? "").not.toContain("companyProtection");
  });

  it("follows the stored marker, not the group", () => {
    using moved = renderRow({ thread: threadWith(["cn:company"], "开源"), variant });
    using grouped = renderRow({ thread: threadWith([], "ETECH"), variant });
    expect(moved.shield()).toBeTruthy();
    expect(grouped.shield()).toBeNull();
  });

  it("explains the protection without opening the thread", () => {
    using view = renderRow({ thread: threadWith(["cn:company"]), variant });
    act(() => view.shield()!.click());
    expect(spies.alert).toHaveBeenCalledExactlyOnceWith(
      PROTECTED,
      "Dispatching this thread to models and devices is restricted.",
    );
    expect(view.onSelectThread).not.toHaveBeenCalled();
    act(() => view.row().click());
    expect(view.onSelectThread).toHaveBeenCalledOnce();
  });
});

it("offers no tag entry in the long-press menu", () => {
  using _view = renderRow({ thread: threadWith(["ETECH"]), canOperate: true });
  expect(spies.menuIds).toContain("rename");
  expect(spies.menuIds.filter((id) => id.includes("tag"))).toEqual([]);
});

it("keeps a protected mounted title out of visible progress and the row accessibility label", () => {
  const main = threadWith([]);
  const title = "Private payroll migration";
  const child: EnvironmentThreadShell = {
    ...main,
    id: ThreadId.make("mounted-approval"),
    title,
    hasPendingApprovals: true,
    source: {
      ...main.source,
      tags: [ThreadTag.make("cn:company"), ThreadTag.make(researchTagFor(main.id))],
    },
  };
  shellState.registry.set(shellState.shells, [main, child]);
  using view = renderRow({ thread: main });
  const progress = "Waiting for approval: Mounted thread";
  expect(view.container.textContent).toContain(progress);
  expect(view.container.textContent).not.toContain("Private payroll");
  expect(view.row().getAttribute("aria-label")).toContain(progress);
  expect(view.row().getAttribute("aria-label")).not.toContain("Private payroll");
});
