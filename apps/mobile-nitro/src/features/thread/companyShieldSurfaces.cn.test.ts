// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the real agents screen, tree row, linked-thread screen and shield render; only native modules and app state are stood in.
// fork: 子智能体子行和跨机只读页的盾牌。只看该行子会话、或对端发来的会话上存的标记。
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import { previewThreads } from "@t3tools/client-runtime/thread-row-preview-threads";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

/** 假 atom：`{ v }` 就是读到的值。 */
const spies = vi.hoisted(() => ({
  alert: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  descendants: { v: [] as unknown[] },
  parent: { v: null as unknown },
  read: true,
  familyRead: "settled" as "settled" | "pending" | "failed",
  projection: { v: null as { runs: []; subagents: OrchestrationV2Subagent[] } | null },
  linked: { v: null as unknown },
}));

const { registry, visible } = await vi.hoisted(async () => {
  const { Atom, AtomRegistry } = await import("effect/reactivity");
  return {
    registry: AtomRegistry.make(),
    visible: Atom.make<readonly EnvironmentThreadShell[]>([]),
  };
});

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
vi.mock("app-t3uikit", () => ({ ContextMenuView: vi.fn() }));
vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
vi.mock("nitro-ui-navigation", () => ({
  useNavigation: () => ({ push: spies.push, replace: spies.replace }),
  useRoute: () => ({
    params: {
      environmentId: "env-1",
      viaEnvironmentId: "env-1",
      threadId: "parent",
      label: "Studio",
    },
  }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: any, select?: (value: unknown) => unknown) => {
    const value = "v" in atom ? atom.v : registry.get(atom);
    return select ? select(value) : value;
  },
  useAtomMount: () => {},
  useAtomRefresh: () => () => {},
}));
vi.mock("../../ui/theme.ts", () => {
  const theme = new Proxy({}, { get: () => "#000000" });
  return { useTheme: () => theme };
});
vi.mock("../../ui/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../ui/uikit.ts", () => ({ alert: spies.alert }));
vi.mock("../../ui/NavigationBar.tsx", () => ({ NavigationBar: "NavigationBar" }));
vi.mock("../../ui/ScrollPage.tsx", () => ({
  ScrollPage: (props: { children?: unknown }) => props.children,
}));
vi.mock("../../ui/GlassSurface.tsx", () => ({ GlassSurface: "GlassSurface" }));
vi.mock("../../ui/Button.tsx", () => ({ Button: "Button" }));
vi.mock("../../ui/ActivityIndicator.tsx", () => ({ ActivityIndicator: "ActivityIndicator" }));
vi.mock("../../ui/bottomInsets.ts", () => ({ useFloatingBottom: () => 0 }));
vi.mock("../../ui/safeArea.ts", () => ({ useSafeArea: () => ({ left: 0, right: 0 }) }));
vi.mock("../markdown/Markdown.tsx", () => ({ Markdown: () => null }));
vi.mock("../../i18n/messages.ts", async () => {
  const { m } = await import("gt-i18n");
  return { m, useMessages: () => m, useLocale: () => "en" };
});
vi.mock("../../navigation/splitView.ts", () => ({ useInspectorPane: () => null }));
vi.mock("../../state/environments.ts", () => ({
  environmentPresentations: {
    presentationsAtom: { v: new Map() },
    presentationAtom: () => ({ v: undefined }),
  },
}));
vi.mock("../../state/peerLinks.ts", () => ({
  peerLinkEnvironment: {
    names: () => ({ v: null }),
    threadView: () => ({ v: { _tag: "Initial" } }),
    lastThreadView: () => spies.linked,
  },
}));
vi.mock("../../state/registry.ts", () => ({ appAtomRegistry: { get: () => new Map() } }));
vi.mock("../home/ThreadListRow.tsx", () => ({ prColor: vi.fn() }));
vi.mock("./threadCaptainActions.ts", () => ({ moveThreadToCaptain: vi.fn() }));
vi.mock("../../state/server.ts", () => ({
  serverEnvironment: { configValueAtom: () => ({ v: null }) },
  useEnvironmentScope: (_id: string, scope: string) =>
    scope === AuthOrchestrationReadScope && spies.read,
  useEnvironmentScopeDenied: () => !spies.read,
}));
vi.mock("../../state/threads.ts", () => ({
  captainRequestsAtom: () => ({ v: [] }),
  captainRequestThreadsAtom: () => ({ v: [] }),
  environmentProjects: { projectsAtom: { v: [] } },
  environmentThreadDetails: { subagentsSourceAtom: () => spies.projection },
  environmentThreadShells: {
    descendantSubagentsAtom: () => spies.descendants,
    excludedSubagentIdsAtom: () => ({ v: new Set() }),
    quietThreadShellAtom: () => spies.parent,
    threadShellsAtom: visible,
  },
  threadFamilies: { familyAtom: () => ({ v: null }), mountAtom: () => ({ v: null }) },
}));
vi.mock("../../state/researchVisibility.cn.ts", () => ({
  researchHiddenKeysAtom: { v: new Set() },
  researchListedAtom: visible,
}));
vi.mock("@t3tools/client-runtime/state/threads", () => ({
  threadFamilyRead: () => spies.familyRead,
}));
vi.mock("../home/threadListActions.ts", () => ({ confirmDeleteThread: vi.fn() }));
vi.mock("./Timeline.tsx", () => ({
  CommandOutputNotice: "CommandOutputNotice",
  DetailText: "DetailText",
}));
vi.mock("../workflows/WorkflowStepCard.tsx", () => ({ workflowQueryError: vi.fn() }));
vi.mock("./QueueSheet.tsx", () => ({ QueuedPill: () => null }));
vi.mock("./SubagentMeta.tsx", () => ({
  buildSubagentProviderLookup: () => ({ byInstanceId: new Map() }),
  MetaElapsed: () => null,
  MetaSeparator: () => null,
  MetaText: () => null,
  SubagentMetadataSegments: () => null,
  SubagentStatusDot: () => null,
  toneColor: () => "#000000",
}));
vi.mock("./ThreadAgentDeliveries.cn.tsx", () => ({
  ThreadAgentDeliveries: () => null,
  useThreadAgentDeliveries: () => ({ entries: [] }),
}));
vi.mock("./threadInspectorContext.ts", () => ({ useThreadInspectorPreviewOpener: () => null }));
vi.mock("./ThreadWorkflowGroup.tsx", () => ({ ThreadWorkflowGroup: () => null }));
vi.mock("./useSubagentStop.ts", () => ({ useSubagentStop: () => null }));

import { type Host, nodes, render, textOf, touch } from "../../testing/nitroTree.cn.ts";
import { LinkedThreadScreen } from "./LinkedThreadScreen.tsx";
import { ThreadAgentsScreen } from "./ThreadAgentsScreen.tsx";

const PROTECTED = "Company data protection is on";
const [sample] = previewThreads({
  environmentId: EnvironmentId.make("env-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse("2026-12-29T12:00:00.000Z"),
  random: null,
});
const source = sample!.thread.source;

const child = (id: string, title: string, tags: ReadonlyArray<string>) => ({
  ...source,
  id,
  title,
  tags,
  archivedAt: null,
  deletedAt: null,
  lineage: { ...source.lineage, parentThreadId: "parent", relationshipToParent: "subagent" },
});

const shields = (root: Host) =>
  nodes(root).filter((node) => node.props.name === "checkmark.shield");
const titleNode = (root: Host, title: string) =>
  nodes(root).findLast((node) => node.type === "Text" && textOf(node) === title)!;

beforeEach(() => {
  vi.clearAllMocks();
  spies.linked.v = null;
  spies.read = true;
  spies.familyRead = "settled";
  spies.projection.v = null;
  registry.set(visible, []);
});

describe("子智能体子行", () => {
  const screen = () => render(createElement(ThreadAgentsScreen));

  it("只按子会话自己的标记画盾牌，点它不打开子会话", () => {
    spies.parent.v = { source: { ...source, id: "parent", tags: ["cn:company"] } };
    spies.descendants.v = [
      child("protected", "Protected child", ["cn:company"]),
      child("ordinary", "Ordinary child", []),
    ];
    const root = screen();
    // 父会话受保护不传给普通子会话。
    expect(shields(root)).toHaveLength(1);
    touch(shields(root)[0]!);
    expect(spies.alert).toHaveBeenCalledExactlyOnceWith(
      PROTECTED,
      "Dispatching this thread to models and devices is restricted.",
    );
    expect(spies.replace).not.toHaveBeenCalled();
    for (const title of ["Protected child", "Ordinary child"]) {
      vi.clearAllMocks();
      touch(titleNode(root, title));
      expect(spies.replace).toHaveBeenCalledOnce();
      expect(spies.alert).not.toHaveBeenCalled();
    }
  });

  it("没有受保护的子会话就没有盾牌", () => {
    spies.descendants.v = [child("ordinary", "Ordinary child", [])];
    expect(shields(screen())).toHaveLength(0);
  });

  it("从同一面板打开挂载会话，读取授权撤销后隐藏两类子会话", () => {
    const parentId = ThreadId.make("parent");
    const environmentId = EnvironmentId.make("env-1");
    const main = presentThreadShell(environmentId, { ...source, id: parentId });
    const mounted = presentThreadShell(environmentId, {
      ...source,
      id: ThreadId.make("mounted"),
      title: "Direct mount",
      tags: [ThreadTag.make(researchTagFor(parentId))],
    });
    registry.set(visible, [main, mounted]);
    spies.descendants.v = [child("native", "Provider child", [])];
    const root = screen();
    expect(titleNode(root, "Provider child")).toBeDefined();
    touch(titleNode(root, mounted.title));
    expect(spies.replace).toHaveBeenCalledWith(
      "Thread",
      expect.objectContaining({ threadId: mounted.id }),
    );

    spies.read = false;
    const denied = screen();
    expect(titleNode(denied, "This connection cannot read child threads.")).toBeDefined();
    expect(titleNode(denied, mounted.title)).toBeUndefined();
    expect(titleNode(denied, "Provider child")).toBeUndefined();
  });

  it("Captain 面板区分直属挂载与受管会话，不重复显示也不挂接管菜单", () => {
    const parentId = ThreadId.make("parent");
    const environmentId = EnvironmentId.make("env-1");
    const captainSource = {
      ...source,
      id: parentId,
      captain: { promotedAt: "2026-12-29T12:00:00.000Z" },
    };
    const main = presentThreadShell(environmentId, captainSource);
    const mounted = presentThreadShell(environmentId, {
      ...source,
      id: ThreadId.make("mounted-captain"),
      title: "Direct mount under captain",
      tags: [ThreadTag.make(researchTagFor(parentId))],
    });
    const staleTaggedDelegate = {
      ...child("dup-delegate", "Stale tagged delegate", [researchTagFor(parentId)]),
    };
    spies.parent.v = main;
    registry.set(visible, [main, mounted]);
    spies.descendants.v = [staleTaggedDelegate];

    const root = screen();
    expect(
      nodes(root).some(
        (node) =>
          node.type === "Text" &&
          textOf(node).includes(
            "Manual mounts stay under your control. Captain stop, remove, and delete actions do not affect them.",
          ),
      ),
    ).toBe(true);
    expect(titleNode(root, "Managed by captain")).toBeDefined();
    expect(
      nodes(root).filter((node) => node.type === "Text" && textOf(node) === mounted.title),
    ).toHaveLength(1);
    expect(
      nodes(root).filter(
        (node) => node.type === "Text" && textOf(node) === "Stale tagged delegate",
      ),
    ).toHaveLength(1);

    const mountedNode = titleNode(root, mounted.title);
    touch(mountedNode);
    expect(spies.replace).toHaveBeenCalledWith(
      "Thread",
      expect.objectContaining({ threadId: mounted.id }),
    );
  });

  it.each(["pending", "failed"] as const)("家族读取 %s 时按当前挂载归属显示", (read) => {
    const parentId = ThreadId.make("parent");
    const environmentId = EnvironmentId.make("env-1");
    const id = ThreadId.make("returned");
    const main = presentThreadShell(environmentId, {
      ...source,
      id: parentId,
      captain: { promotedAt: "2026-12-29T12:00:00.000Z" },
    });
    const title = "Returned and attached";
    const staleTitle = "Previously owned";
    const mountTag = ThreadTag.make(researchTagFor(parentId));
    const mounted = presentThreadShell(environmentId, {
      ...source,
      id,
      title,
      tags: [mountTag],
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    });
    const managed = {
      ...source,
      id: ThreadId.make("managed"),
      title: "Managed with an old mount tag",
      tags: [mountTag],
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "subagent",
      },
    } as const;
    spies.parent.v = main;
    registry.set(visible, [main, mounted, presentThreadShell(environmentId, managed)]);
    spies.descendants.v = [managed];
    spies.familyRead = read;
    spies.projection.v = {
      runs: [],
      subagents: [
        {
          id: NodeId.make("old-delegation"),
          threadId: parentId,
          runId: null,
          parentNodeId: NodeId.make("parent-root"),
          origin: "app_owned",
          createdBy: "user",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: source.providerInstanceId,
          providerThreadId: null,
          childThreadId: id,
          nativeTaskRef: null,
          prompt: staleTitle,
          title: staleTitle,
          model: null,
          status: "cancelled",
          result: null,
          startedAt: source.createdAt,
          completedAt: source.createdAt,
          updatedAt: source.createdAt,
        },
      ],
    };

    const root = screen();
    const titles = nodes(root)
      .filter((node) => node.type === "Text")
      .map(textOf);
    expect(titles.filter((text) => text === title)).toHaveLength(1);
    expect(titles.filter((text) => text === managed.title)).toHaveLength(1);
    expect(titles).not.toContain(staleTitle);
    touch(titleNode(root, title));
    expect(spies.replace).toHaveBeenCalledWith("Thread", expect.objectContaining({ threadId: id }));
  });
});

describe("跨机只读页", () => {
  const view = (tags: ReadonlyArray<string> | undefined) => ({
    error: null,
    history: { loading: false, failed: false },
    loadEarlier: () => {},
    thread: {
      historyCursor: null,
      projection: {
        thread: { ...source, tags },
        visibleTurnItems: [],
        attempts: [],
        nodes: [],
        runs: [],
        subagents: [],
        providerTurns: [],
        providerSessions: [],
        providerThreads: [],
        runtimeRequests: [],
        messages: [],
        plans: [],
        checkpoints: [],
        checkpointScopes: [],
        contextHandoffs: [],
        contextTransfers: [],
      },
    },
  });
  const bar = () => {
    const root = render(createElement(LinkedThreadScreen));
    return nodes(root).find((node) => node.type === "NavigationBar");
  };

  it("对端会话带标记时，头部有保护项", () => {
    spies.linked.v = view(["cn:company"]);
    const actions = bar()!.props.actions as {
      items: Array<{ id: string; title: string }>;
      onSelect: (id: string) => void;
    };
    expect(actions.items.map((item) => item.title)).toEqual([PROTECTED]);
    actions.onSelect(actions.items[0]!.id);
    expect(spies.alert).toHaveBeenCalledOnce();
  });

  it.each([[undefined], [[]], [["紧急"]]])("标记是 %j 时不画头部", (tags) => {
    spies.linked.v = view(tags);
    expect(bar()).toBeUndefined();
  });

  it("还没读到对端会话时不猜", () => {
    expect(bar()).toBeUndefined();
  });
});
