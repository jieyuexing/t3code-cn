import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "../environment/scoped.ts";
import {
  createDirectChildWorkAtom,
  createVisibleMountedChildrenAtom,
  indexDirectChildWork,
  threadRowProgressLine,
  summarizeDirectChildWork,
  visibleMountedChildren,
} from "./childThreads.cn.ts";
import { type EnvironmentThreadShell, presentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { COMPANY_MARKER_TAG, researchTagFor } from "./researchThreads.cn.ts";

const env = EnvironmentId.make("env-local");
const remoteEnv = EnvironmentId.make("env-remote");
const runId = RunId.make("run-1");

function makeThread(
  id: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly title?: string;
    readonly main?: string;
    readonly parent?: string;
    readonly sideChat?: boolean;
    readonly delegatedFrom?: { readonly environmentId: EnvironmentId; readonly threadId: string };
    readonly status?: EnvironmentThreadShell["source"]["status"];
    readonly latestRunStatus?:
      | "running"
      | "completed"
      | "failed"
      | "cancelled"
      | "interrupted"
      | "rolled_back"
      | "preparing"
      | "queued";
    readonly latestRunCompletedAt?: string | null;
    readonly latestRunStartedAt?: string | null;
    readonly lastVisitedAt?: string | null;
    readonly lastErrorClass?: NonNullable<EnvironmentThreadShell["runtime"]>["lastErrorClass"];
    readonly lastErrorCode?: string | null;
    readonly blockedOnThreadWait?: boolean;
    readonly connectionPhase?: EnvironmentThreadShell["connectionPhase"];
    readonly remoteWorking?: boolean;
    readonly archivedAt?: string | null;
    readonly deletedAt?: DateTime.Utc | null;
    readonly handoffState?: "pending" | "departing" | "departed";
    readonly hasPendingApprovals?: boolean;
    readonly hasPendingUserInput?: boolean;
    readonly hasActionableProposedPlan?: boolean;
    readonly pendingSubagentRequest?: EnvironmentThreadShell["pendingSubagentRequest"];
    readonly pendingRuntimeRequest?: EnvironmentThreadShell["source"]["pendingRuntimeRequest"];
    readonly pendingBackgroundTasks?: EnvironmentThreadShell["pendingBackgroundTasks"];
    readonly latestRunPermissionDenied?: boolean;
    readonly captain?: EnvironmentThreadShell["captain"];
    readonly runningSubagentCount?: number;
    readonly tags?: readonly string[];
    readonly updatedAt?: string;
  } = {},
): EnvironmentThreadShell {
  const threadEnv = options.environmentId ?? env;
  const threadId = ThreadId.make(id);
  const tags = [
    ...(options.tags ?? []),
    ...(options.main ? [researchTagFor(ThreadId.make(options.main))] : []),
  ].map((tag) => ThreadTag.make(tag));
  const lineage = options.parent
    ? {
        ...v2ThreadShell.lineage,
        parentThreadId: ThreadId.make(options.parent),
        rootThreadId: ThreadId.make(options.parent),
        relationshipToParent: "subagent" as const,
        sideChat: options.sideChat === true,
      }
    : v2ThreadShell.lineage;
  const source = {
    ...v2ThreadShell,
    id: threadId,
    title: options.title ?? id,
    lineage,
    delegatedFrom: options.delegatedFrom
      ? {
          environmentId: options.delegatedFrom.environmentId,
          threadId: ThreadId.make(options.delegatedFrom.threadId),
          title: "Parent",
        }
      : undefined,
    status: options.status ?? "idle",
    latestRunId: options.latestRunStatus ? runId : null,
    activeRunId:
      options.latestRunStatus === "running" ||
      options.latestRunStatus === "preparing" ||
      options.latestRunStatus === "queued"
        ? runId
        : null,
    blockedOnThreadWait: options.blockedOnThreadWait ?? false,
    deletedAt: options.deletedAt ?? null,
    pendingRuntimeRequest: options.pendingRuntimeRequest ?? null,
    pendingBackgroundTasks: options.pendingBackgroundTasks ?? [],
    latestRunPermissionDenied: options.latestRunPermissionDenied ?? false,
    captain: options.captain,
    runningSubagentCount: options.runningSubagentCount,
    tags,
  };
  const presented = presentThreadShell(threadEnv, source);
  const latestRun = options.latestRunStatus
    ? {
        runId,
        status: options.latestRunStatus,
        requestedAt: options.latestRunStartedAt ?? "2027-01-02T01:00:00.000Z",
        startedAt: options.latestRunStartedAt ?? "2027-01-02T01:00:00.000Z",
        completedAt: options.latestRunCompletedAt ?? null,
        assistantMessageId: null,
      }
    : null;
  const runtime = options.latestRunStatus
    ? {
        status: options.latestRunStatus,
        activeRunId:
          options.latestRunStatus === "running" ||
          options.latestRunStatus === "preparing" ||
          options.latestRunStatus === "queued"
            ? runId
            : null,
        providerInstanceId: presented.providerInstanceId,
        providerName: null,
        lastError: null,
        lastErrorClass: options.lastErrorClass ?? null,
        lastErrorCode: options.lastErrorCode ?? null,
        updatedAt: options.updatedAt ?? "2027-01-02T01:05:00.000Z",
      }
    : null;
  return {
    ...presented,
    title: options.title ?? id,
    archivedAt: options.archivedAt ?? null,
    connectionPhase: options.connectionPhase,
    remoteWorking: options.remoteWorking,
    hasPendingApprovals: options.hasPendingApprovals ?? false,
    hasPendingUserInput: options.hasPendingUserInput ?? false,
    hasActionableProposedPlan: options.hasActionableProposedPlan ?? false,
    pendingSubagentRequest: options.pendingSubagentRequest ?? null,
    pendingBackgroundTasks: options.pendingBackgroundTasks ?? [],
    lastVisitedAt: options.lastVisitedAt ?? null,
    latestRun,
    runtime,
    updatedAt: options.updatedAt ?? "2027-01-02T01:05:00.000Z",
    source: {
      ...presented.source,
      deletedAt: options.deletedAt ?? null,
      handoff: options.handoffState
        ? ({ state: options.handoffState } as NonNullable<
            EnvironmentThreadShell["source"]["handoff"]
          >)
        : undefined,
    },
  };
}

const refOf = (thread: EnvironmentThreadShell) => ({
  environmentId: thread.environmentId,
  threadId: thread.id,
});

const progressFor = (
  parent: EnvironmentThreadShell,
  all: readonly EnvironmentThreadShell[],
  visible: readonly EnvironmentThreadShell[] = all,
  captainNeeds: readonly EnvironmentThreadShell[] = [],
  nowMs = Number.POSITIVE_INFINITY,
) => {
  const index = indexDirectChildWork(all, visible, nowMs);
  const summary = summarizeDirectChildWork(index, scopedThreadKey(refOf(parent)), captainNeeds);
  return threadRowProgressLine(parent, summary, mSource);
};

describe("direct child progress index and row line", () => {
  it("reports meaningful mounted and delegated work on a regular main thread", () => {
    const main = makeThread("main", { title: "Main" });
    const mountedWorking = makeThread("mounted-work", {
      title: "Auth refactor",
      main: main.id,
      latestRunStatus: "running",
    });
    const delegatedApproval = makeThread("sub-approve", {
      title: "API tests",
      parent: main.id,
      hasPendingApprovals: true,
    });
    const delegatedRemote = makeThread("remote-sub", {
      environmentId: remoteEnv,
      title: "Build Linux",
      delegatedFrom: { environmentId: env, threadId: main.id },
      latestRunStatus: "running",
    });

    const line = progressFor(main, [main, mountedWorking, delegatedApproval, delegatedRemote]);
    expect(line).toEqual({
      text: "Waiting for approval: API tests · Running: Auth refactor (+1)",
      working: 0,
      nativeStatus: false,
    });
  });

  it("prioritizes attention and failures cleanly and caps to two short segments", () => {
    const main = makeThread("main");
    const approve = makeThread("c1", {
      title: "Auth fix",
      main: main.id,
      hasPendingApprovals: true,
    });
    const failed = makeThread("c2", {
      title: "Unit tests",
      parent: main.id,
      latestRunStatus: "failed",
      latestRunCompletedAt: "2027-01-02T01:10:00.000Z",
    });
    const running = makeThread("c3", {
      title: "Lint pass",
      parent: main.id,
      latestRunStatus: "running",
    });
    const limited = makeThread("c4", {
      title: "Codegen",
      main: main.id,
      latestRunStatus: "failed",
      lastErrorClass: "usage_limit",
      latestRunCompletedAt: "2027-01-02T01:12:00.000Z",
    });

    expect(progressFor(main, [main, approve, failed, running, limited])?.text).toBe(
      "Waiting for approval: Auth fix · Limit hit: Codegen (+1)",
    );
  });

  it("preserves non-blank native captain status and uses visible connected working count", () => {
    const captain = makeThread("captain", {
      captain: { promotedAt: "2027-01-02T00:00:00.000Z", status: "  Reviewing PR #42  " },
      runningSubagentCount: 5,
    });
    const working = makeThread("w1", {
      title: "Worker 1",
      parent: captain.id,
      latestRunStatus: "running",
    });
    const cancelled = makeThread("c1", {
      title: "Cancelled",
      parent: captain.id,
      latestRunStatus: "cancelled",
      latestRunCompletedAt: "2027-01-02T01:02:00.000Z",
    });
    const hidden = makeThread("h1", {
      title: "Secret work",
      parent: captain.id,
      latestRunStatus: "running",
    });

    expect(
      progressFor(captain, [captain, working, cancelled, hidden], [captain, working, cancelled]),
    ).toEqual({
      text: "Reviewing PR #42",
      working: 1,
      nativeStatus: true,
    });
  });

  it("shows a protected mounted request before the captain's native status", () => {
    const captain = makeThread("captain", {
      captain: { promotedAt: "2027-01-02T00:00:00.000Z", status: "Everything is fine" },
    });
    const mounted = makeThread("mounted", {
      title: "Private contract name",
      main: captain.id,
      hasPendingApprovals: true,
      tags: [COMPANY_MARKER_TAG],
    });
    const delegated = makeThread("working", { parent: captain.id, latestRunStatus: "running" });

    expect(progressFor(captain, [captain, mounted, delegated])).toEqual({
      text: "Waiting for approval: Mounted thread · Everything is fine",
      working: 1,
      nativeStatus: true,
    });
  });

  it("delays an answerable delegated question and actively restores it after 30 seconds", () => {
    const askedAt = DateTime.makeUnsafe("2027-01-02T01:00:00.000Z");
    vi.useFakeTimers({ now: DateTime.toEpochMillis(askedAt) });
    const registry = AtomRegistry.make();
    try {
      const parent = makeThread("main", { status: "running", latestRunStatus: "running" });
      const request = { id: "question" as never, kind: "user_input" as const, createdAt: askedAt };
      const child = makeThread("delegated", {
        parent: parent.id,
        hasPendingUserInput: true,
        pendingRuntimeRequest: request,
      });
      const other = makeThread("other");
      const later = makeThread("later", {
        parent: other.id,
        hasPendingUserInput: true,
        pendingRuntimeRequest: { ...request, createdAt: DateTime.add(askedAt, { seconds: 5 }) },
      });
      const shells = Atom.make<readonly EnvironmentThreadShell[]>([parent, child, other, later]);
      const work = createDirectChildWorkAtom({
        threadShellsAtom: shells,
        visibleThreadShellsAtom: shells,
        captainRequestThreadsAtom: () => Atom.make([]),
      });
      const events: Array<string | undefined> = [];
      const otherEvents: Array<string | undefined> = [];
      registry.subscribe(
        work(refOf(parent)),
        (summary) => {
          events.push(threadRowProgressLine(parent, summary, mSource)?.text);
        },
        { immediate: true },
      );
      registry.subscribe(
        work(refOf(other)),
        (summary) => {
          otherEvents.push(threadRowProgressLine(other, summary, mSource)?.text);
        },
        { immediate: true },
      );

      expect(events).toEqual(["Running: delegated"]);
      expect(otherEvents).toEqual(["Running: later"]);
      vi.advanceTimersByTime(29_999);
      expect(events).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(events).toEqual(["Running: delegated", "Waiting for input: delegated"]);
      expect(otherEvents).toHaveLength(1);
      vi.advanceTimersByTime(5_000);
      expect(otherEvents).toEqual(["Running: later", "Waiting for input: later"]);
    } finally {
      registry.dispose();
      vi.useRealTimers();
    }
  });

  it("shows approval, user-only input and mounted input immediately on a working main thread", () => {
    const parent = makeThread("main", { status: "running" });
    const createdAt = DateTime.makeUnsafe("2027-01-02T01:00:00.000Z");
    const request = { id: "question" as never, kind: "user_input" as const, createdAt };
    const approval = makeThread("approval", {
      parent: parent.id,
      hasPendingApprovals: true,
      pendingRuntimeRequest: { ...request, kind: "command" },
    });
    const userOnly = makeThread("user-only", {
      parent: parent.id,
      hasPendingUserInput: true,
      pendingRuntimeRequest: { ...request, userOnly: true },
    });
    const mounted = makeThread("mounted", {
      main: parent.id,
      hasPendingUserInput: true,
      pendingRuntimeRequest: request,
    });
    for (const [child, text] of [
      [approval, "Waiting for approval: approval"],
      [userOnly, "Waiting for input: user-only"],
      [mounted, "Waiting for input: mounted"],
    ] as const) {
      const shells = [parent, child];
      expect(progressFor(parent, shells, shells, [], DateTime.toEpochMillis(createdAt))?.text).toBe(
        text,
      );
    }
  });

  it("shows the question early if its coordinator already finished the follow-up", () => {
    const createdAt = DateTime.makeUnsafe("2027-01-02T01:00:00.000Z");
    const requestedAt = DateTime.add(createdAt, { seconds: 1 });
    const main = makeThread("main", { status: "completed" });
    const parent = {
      ...main,
      source: { ...main.source, activityRunStatus: null, latestRunRequestedAt: requestedAt },
    };
    const child = makeThread("delegated", {
      parent: parent.id,
      hasPendingUserInput: true,
      pendingRuntimeRequest: { id: "question" as never, kind: "user_input", createdAt },
    });
    const shells = [parent, child];
    expect(progressFor(parent, shells, shells, [], DateTime.toEpochMillis(requestedAt))?.text).toBe(
      "Waiting for input: delegated",
    );
  });

  it("falls back to computed summary when native captain status is blank", () => {
    const captain = makeThread("captain", {
      captain: { promotedAt: "2027-01-02T00:00:00.000Z", status: "   " },
    });
    const mounted = makeThread("m1", {
      title: "Schema audit",
      main: captain.id,
      latestRunStatus: "running",
    });

    expect(progressFor(captain, [captain, mounted])).toEqual({
      text: "Running: Schema audit",
      working: 0,
      nativeStatus: false,
    });
  });

  it("honors captain 30s grace for delegated user_input while surfacing mounted, userOnly, and escalated asks", () => {
    const captain = makeThread("captain", {
      captain: { promotedAt: "2027-01-02T00:00:00.000Z" },
    });
    const graceQuestion = {
      id: "req-1" as never,
      kind: "user_input" as const,
      createdAt: DateTime.makeUnsafe("2027-01-02T01:00:00.000Z"),
    };
    const delegatedInGrace = makeThread("d-grace", {
      title: "Grace child",
      parent: captain.id,
      hasPendingUserInput: true,
      pendingRuntimeRequest: graceQuestion,
    });
    expect(
      progressFor(captain, [captain, delegatedInGrace], [captain, delegatedInGrace], [])?.text,
    ).toBe("Running: Grace child");

    const mountedQuestion = makeThread("m-ask", {
      title: "Mounted ask",
      main: captain.id,
      hasPendingUserInput: true,
      pendingRuntimeRequest: graceQuestion,
    });
    expect(
      progressFor(captain, [captain, mountedQuestion], [captain, mountedQuestion], [])?.text,
    ).toBe("Waiting for input: Mounted ask");

    const userOnlyChild = makeThread("d-user", {
      title: "Secret login",
      parent: captain.id,
      hasPendingUserInput: true,
      pendingRuntimeRequest: { ...graceQuestion, userOnly: true },
    });
    expect(progressFor(captain, [captain, userOnlyChild], [captain, userOnlyChild], [])?.text).toBe(
      "Waiting for input: Secret login",
    );

    const grandchild = makeThread("grand", {
      title: "Grandchild approve",
      parent: delegatedInGrace.id,
      hasPendingApprovals: true,
    });
    const hiddenGrandchild = makeThread("hidden-grand", {
      title: "Hidden secret",
      parent: delegatedInGrace.id,
      hasPendingApprovals: true,
    });
    const line = progressFor(
      captain,
      [captain, delegatedInGrace, grandchild, hiddenGrandchild],
      [captain, delegatedInGrace, grandchild],
      [grandchild, hiddenGrandchild],
    );
    expect(line?.text).toBe("Waiting for approval: Grandchild approve · Running: Grace child");
  });

  it("excludes completed, cancelled, interrupted, hidden, archived, deleted, departed, side chats, stale failures, and disconnected children", () => {
    const main = makeThread("main", { runningSubagentCount: 4 });
    const badSamples = [
      makeThread("done", {
        title: "Done task",
        main: main.id,
        latestRunStatus: "completed",
        latestRunCompletedAt: "2027-01-02T01:02:00.000Z",
        pendingBackgroundTasks: [{ kind: "command", taskId: "dev-server" }],
      }),
      makeThread("cancelled", {
        title: "Cancelled task",
        parent: main.id,
        latestRunStatus: "cancelled",
        latestRunCompletedAt: "2027-01-02T01:02:00.000Z",
        pendingBackgroundTasks: [{ kind: "command", taskId: "leftover", awaited: true }],
      }),
      makeThread("interrupted", {
        title: "Stopped task",
        main: main.id,
        latestRunStatus: "interrupted",
        latestRunCompletedAt: "2027-01-02T01:02:00.000Z",
      }),
      makeThread("rolled-back", {
        title: "Rolled back",
        parent: main.id,
        latestRunStatus: "rolled_back",
      }),
      makeThread("side", {
        title: "Side chat",
        parent: main.id,
        sideChat: true,
        latestRunStatus: "running",
      }),
      makeThread("archived", {
        title: "Archived",
        parent: main.id,
        archivedAt: "2027-01-02T01:00:00.000Z",
        latestRunStatus: "running",
      }),
      makeThread("deleted", {
        title: "Deleted",
        parent: main.id,
        deletedAt: DateTime.makeUnsafe("2027-01-02T01:00:00.000Z"),
        latestRunStatus: "running",
      }),
      makeThread("departed", {
        title: "Departed",
        parent: main.id,
        handoffState: "departed",
        latestRunStatus: "running",
      }),
      makeThread("seen-fail", {
        title: "Seen failure",
        main: main.id,
        latestRunStatus: "failed",
        latestRunCompletedAt: "2027-01-02T01:00:00.000Z",
        lastVisitedAt: "2027-01-02T01:05:00.000Z",
      }),
      makeThread("offline-child", {
        title: "Offline child",
        main: main.id,
        latestRunStatus: "running",
        connectionPhase: "offline",
      }),
    ];
    const hidden = makeThread("hidden", {
      title: "Private secret",
      main: main.id,
      latestRunStatus: "running",
    });

    const all = [main, ...badSamples, hidden];
    const visible = [main, ...badSamples];
    expect(progressFor(main, all, visible)).toBeNull();

    const offlineMain = { ...main, connectionPhase: "offline" as const };
    const liveChild = makeThread("live", {
      title: "Live",
      main: main.id,
      latestRunStatus: "running",
    });
    expect(progressFor(offlineMain, [offlineMain, liveChild])).toBeNull();
  });

  it.each(["mounted", "delegated"] as const)(
    "redacts a %s child's title when its company tag changes without replacing the request",
    (kind) => {
      const main = makeThread("main");
      const request = {
        id: "same-request" as never,
        kind: "user_input" as const,
        createdAt: DateTime.makeUnsafe("2027-01-02T01:00:00.000Z"),
      };
      const child = makeThread("child", {
        title: "Private project name",
        ...(kind === "mounted" ? { main: main.id } : { parent: main.id }),
        hasPendingUserInput: true,
        pendingRuntimeRequest: request,
      });
      const tagged = {
        ...child,
        source: {
          ...child.source,
          tags: [...(child.source.tags ?? []), ThreadTag.make(COMPANY_MARKER_TAG)],
        },
      };
      expect(progressFor(main, [main, child])?.text).toBe(
        "Waiting for input: Private project name",
      );
      expect(progressFor(main, [main, tagged])?.text).toBe(
        kind === "mounted" ? "Waiting for input: Mounted thread" : "Waiting for input: Subagent",
      );
      const protectedMain = {
        ...main,
        source: { ...main.source, tags: [ThreadTag.make(COMPANY_MARKER_TAG)] },
      };
      expect(progressFor(protectedMain, [protectedMain, tagged])?.text).toBe(
        "Waiting for input: Private project name",
      );
      if (kind === "mounted") {
        const unmounted = { ...tagged, source: { ...tagged.source, tags: [] } };
        expect(progressFor(main, [main, unmounted])).toBeNull();
      }
    },
  );

  it("reads fresh visibility, connection and protection for a stale Captain escalation", () => {
    const captain = makeThread("captain", {
      captain: { promotedAt: "2027-01-02T00:00:00.000Z" },
    });
    const child = makeThread("child", { parent: captain.id });
    const raised = makeThread("grandchild", {
      title: "Private approval title",
      parent: child.id,
      hasPendingUserInput: true,
      pendingRuntimeRequest: {
        id: "same-escalation" as never,
        kind: "user_input",
        createdAt: DateTime.makeUnsafe("2027-01-02T01:00:00.000Z"),
      },
    });
    const tagged = {
      ...raised,
      source: { ...raised.source, tags: [ThreadTag.make(COMPANY_MARKER_TAG)] },
    };
    const original = [captain, child, raised];
    const all = Atom.make<readonly EnvironmentThreadShell[]>(original);
    const visible = Atom.make<readonly EnvironmentThreadShell[]>(original);
    const candidates = Atom.make<readonly EnvironmentThreadShell[]>([raised]);
    const row = createDirectChildWorkAtom({
      threadShellsAtom: all,
      visibleThreadShellsAtom: visible,
      captainRequestThreadsAtom: () => candidates,
    })(refOf(captain), true);
    const registry = AtomRegistry.make();
    const read = () => threadRowProgressLine(captain, registry.get(row), mSource)?.text;
    expect(read()).toBe("Waiting for input: Private approval title");

    // 候选和请求 ID 均保持原样，甚至完整列表仍持有旧对象。
    registry.set(visible, [captain, child, tagged]);
    expect(read()).toBe("Waiting for input: Thread");
    const redacted = registry.get(row);
    registry.set(visible, [captain, child, { ...tagged, updatedAt: "2027-01-02T02:00:00.000Z" }]);
    expect(registry.get(row)).toBe(redacted);

    registry.set(visible, [captain, child]);
    expect(read()).toBeUndefined();
    registry.set(visible, [captain, child, { ...tagged, connectionPhase: "connecting" }]);
    expect(read()).toBeUndefined();
    registry.set(visible, [
      captain,
      child,
      {
        ...tagged,
        hasPendingUserInput: false,
        source: { ...tagged.source, pendingRuntimeRequest: null },
      },
    ]);
    expect(read()).toBeUndefined();
  });

  it("enforces the 1-level mount rule even when the middle link is hidden", () => {
    const a = makeThread("a");
    const b = makeThread("b", { main: a.id, title: "Middle" });
    const c = makeThread("c", { main: b.id, title: "Nested", latestRunStatus: "running" });

    // b is hidden from visible, yet researchLinks(all) still sees b -> a so c must not appear under b.
    const index = indexDirectChildWork([a, b, c], [a, c], Number.POSITIVE_INFINITY);
    expect(index.byParentKey.size).toBe(0);
  });

  it("deduplicates a child linked as both mounted and delegated and surfaces holding background wait", () => {
    const main = makeThread("main");
    const dual = makeThread("dual", {
      title: "Deploy job",
      main: main.id,
      delegatedFrom: { environmentId: env, threadId: main.id },
      latestRunStatus: "completed",
      latestRunCompletedAt: "2027-01-02T01:01:00.000Z",
      pendingBackgroundTasks: [{ kind: "command", taskId: "watch", awaited: true }],
    });
    expect(progressFor(main, [main, dual])?.text).toBe("Waiting on background: Deploy job");
  });

  it("surfaces unseen permission denial on a completed child and clips multiline/emoji titles safely", () => {
    const main = makeThread("main");
    const denied = makeThread("denied", {
      title: "Deploy\nprod   🚀12345678901234567890123456",
      main: main.id,
      latestRunStatus: "completed",
      latestRunCompletedAt: "2027-01-02T01:01:00.000Z",
      latestRunPermissionDenied: true,
    });
    const text = progressFor(main, [main, denied])?.text;
    expect(text).toBe("Needs you: Deploy prod 🚀1234567890…");

    const emptyTitle = makeThread("empty", {
      title: "   ",
      main: main.id,
      latestRunStatus: "running",
    });
    expect(progressFor(main, [main, emptyTitle])?.text).toBe("Running: Mounted thread");
  });

  it("resolves mounts within their environment even when parent and child IDs repeat", () => {
    const localParent = makeThread("same-main");
    const remoteParent = makeThread("same-main", { environmentId: remoteEnv });
    const localChild = makeThread("same-child", { main: localParent.id });
    const remoteChild = makeThread("same-child", {
      environmentId: remoteEnv,
      main: remoteParent.id,
    });
    const orphan = makeThread("orphan", { main: "only-remote" });
    const remoteOnly = makeThread("only-remote", { environmentId: remoteEnv });
    const all = [remoteParent, localParent, remoteChild, localChild, orphan, remoteOnly];
    expect(visibleMountedChildren(refOf(localParent), all, all)).toEqual([localChild]);
    expect(visibleMountedChildren(refOf(remoteParent), all, all)).toEqual([remoteChild]);
    expect(visibleMountedChildren(refOf(remoteOnly), all, all)).toEqual([]);
    expect(visibleMountedChildren(refOf(localParent), all, [localParent, remoteChild])).toEqual([]);
  });

  it("only notifies mounted-panel subscribers when their visible mounted shells change", () => {
    const parent = makeThread("captain");
    const child = makeThread("mounted", { main: parent.id });
    const unrelated = makeThread("other", { environmentId: remoteEnv });
    const all = Atom.make<readonly EnvironmentThreadShell[]>([parent, child, unrelated]);
    const visible = Atom.make<readonly EnvironmentThreadShell[]>([parent, child, unrelated]);
    const mounted = createVisibleMountedChildrenAtom(all, visible)(refOf(parent));
    const registry = AtomRegistry.make();
    const updates: (readonly EnvironmentThreadShell[])[] = [];
    const unsubscribe = registry.subscribe(mounted, (value) => updates.push(value), {
      immediate: true,
    });

    try {
      const initial = registry.get(mounted);
      expect(initial).toEqual([child]);
      const streaming = makeThread("other", {
        environmentId: remoteEnv,
        latestRunStatus: "running",
      });
      registry.set(all, [parent, child, streaming]);
      registry.set(visible, [parent, child, streaming]);
      expect(updates).toHaveLength(1);
      expect(registry.get(mounted)).toBe(initial);

      const active = makeThread("mounted", { main: parent.id, latestRunStatus: "running" });
      registry.set(all, [parent, active, streaming]);
      registry.set(visible, [parent, active, streaming]);
      expect(updates).toEqual([[child], [active]]);

      registry.set(visible, [parent, streaming]);
      expect(updates).toEqual([[child], [active], []]);
      registry.set(visible, [parent, active, streaming]);
      expect(updates).toEqual([[child], [active], [], [active]]);

      const detached = makeThread("mounted", { latestRunStatus: "running" });
      registry.set(all, [parent, detached, streaming]);
      registry.set(visible, [parent, detached, streaming]);
      expect(updates).toEqual([[child], [active], [], [active], []]);
    } finally {
      unsubscribe();
      registry.dispose();
    }
  });

  it("keeps idle and unrelated row atoms referentially stable across streaming updates", () => {
    const mainA = makeThread("main-a");
    const childA = makeThread("child-a", {
      title: "Build A",
      main: mainA.id,
      latestRunStatus: "running",
      updatedAt: "2027-01-02T01:05:00.000Z",
    });
    const mainB = makeThread("main-b");
    const idleMain = makeThread("idle");
    const allThreadsAtom = Atom.make<readonly EnvironmentThreadShell[]>([
      mainA,
      childA,
      mainB,
      idleMain,
    ]);
    const visibleThreadsAtom = Atom.make<readonly EnvironmentThreadShell[]>([
      mainA,
      childA,
      mainB,
      idleMain,
    ]);
    const workAtom = createDirectChildWorkAtom({
      threadShellsAtom: allThreadsAtom,
      visibleThreadShellsAtom: visibleThreadsAtom,
      captainRequestThreadsAtom: () => Atom.make([]),
    });
    const registry = AtomRegistry.make();
    const atomA = workAtom({ environmentId: env, threadId: mainA.id });
    const atomIdle = workAtom(refOf(idleMain));

    const beforeA = registry.get(atomA);
    const beforeIdle = registry.get(atomIdle);
    expect(beforeA?.workingCount).toBe(1);
    expect(beforeIdle).toBeNull();

    // Streaming tick updates updatedAt only; summary identity stays unchanged.
    const tickedChildA = { ...childA, updatedAt: "2027-01-02T01:05:01.000Z" };
    registry.set(allThreadsAtom, [mainA, tickedChildA, mainB, idleMain]);
    registry.set(visibleThreadsAtom, [mainA, tickedChildA, mainB, idleMain]);
    expect(registry.get(atomA)).toBe(beforeA);
    expect(registry.get(atomIdle)).toBeNull();
  });

  it("handles 200 loaded threads in one pass with correct per-parent summaries", () => {
    const threads: EnvironmentThreadShell[] = [];
    for (let i = 0; i < 100; i += 1) {
      const parent = makeThread(`parent-${i}`, { title: `Parent ${i}` });
      const child = makeThread(`child-${i}`, {
        title: `Task ${i}`,
        main: parent.id,
        latestRunStatus: i % 5 === 0 ? "running" : "completed",
        latestRunCompletedAt: i % 5 === 0 ? null : "2027-01-02T01:02:00.000Z",
      });
      threads.push(parent, child);
    }
    const index = indexDirectChildWork(threads, threads, Number.POSITIVE_INFINITY);
    expect(index.byParentKey.size).toBe(20);
    expect(index.visibleByKey.size).toBe(200);
    expect(
      summarizeDirectChildWork(index, scopedThreadKey(refOf(threads[0]!)))?.working[0]?.title,
    ).toBe("Task 0");
    expect(index.byParentKey.get(scopedThreadKey(refOf(threads[2]!)))).toBeUndefined();
  });
});
