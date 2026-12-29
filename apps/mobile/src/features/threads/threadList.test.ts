import { computeThreadMoveAvailability } from "@t3tools/client-runtime/state/thread-order";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import {
  areAllVisibleThreadsSelected,
  beginThreadSelectionDelete,
  enterThreadSelection,
  exitThreadSelection,
  finishThreadSelectionDelete,
  IDLE_THREAD_SELECTION,
  pruneThreadSelection,
  resolveBulkThreadActions,
  threadSelectionKey,
  toggleSelectAllThreads,
  toggleThreadSelection,
} from "@t3tools/client-runtime/state/thread-selection";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { planPinnedReorder } from "@t3tools/client-runtime/state/thread-sort";
import {
  createPendingThreadOrder,
  createThreadMovePlanner,
  threadOrderAfterMove,
  threadDropLifecycle,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
} from "./threadOrder";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { MenuAction } from "@react-native-menu/menu";
import { mSource } from "gt-react-native";
import { describe, expect, it, vi } from "vite-plus/test";
import type { MessageResolver } from "../../i18n/messages";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { makeRawThreadShell, makeThreadShellFixture } from "../../test-fixtures";
import { threadJumpTarget } from "../keyboard/threadKeyboardShortcuts";
import type { MobileThemeVariables } from "../../lib/mobileTheme";
import { threadRowCardStyle, threadRowHeadStyle } from "./threadList";
import * as iosRows from "./thread-list-row-appearance";
import * as androidRows from "./thread-list-row-appearance.android";
import {
  buildThreadListItems,
  buildThreadListRowItems,
  getThreadListOrderedSection,
  getThreadListReorderSection,
  layoutThreadListRowMenuActions,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  resolveThreadListWokeAt,
  threadListRowsAreEqual,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";

const environmentId = EnvironmentId.make("environment-1");
const decodeThreadShell = Schema.decodeUnknownSync(OrchestrationV2ThreadShell);

function makeThread(
  input: Partial<EnvironmentThreadShell> & Pick<EnvironmentThreadShell, "id" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    environmentId,
    ...input,
  });
}

const NOW = "2026-06-02T00:00:00.000Z";

describe("layoutThreadListRowMenuActions", () => {
  const actions = (...ids: string[]): MenuAction[] => ids.map((id) => ({ id, title: id }));
  const leafIds = (items: readonly MenuAction[]): string[] =>
    items.flatMap((item) => (item.subactions ? leafIds(item.subactions) : [item.id!]));

  it("keeps primary actions and Delete at root while grouping secondary actions inside More", () => {
    const full = {
      direct: actions("settle", "snooze", "unpin", "select", "rename"),
      secondary: actions("mark-unread", "regenerate-title"),
      organize: actions(
        "move-workspace",
        "new-thread-on-branch",
        "arrange",
        "move-up",
        "move-down",
      ),
      handOff: actions("continue-elsewhere", "share-guest"),
      trailing: actions("copy-thread", "copy-thread-id", "auto-settle", "archive"),
      destructive: actions("delete"),
    };
    const laidOut = layoutThreadListRowMenuActions(full);

    expect(laidOut.map((action) => action.id)).toEqual([
      "settle",
      "snooze",
      "unpin",
      "select",
      "rename",
      "more",
      "delete",
    ]);
    const more = laidOut.find((action) => action.id === "more");
    expect(more?.subactions?.map((action) => action.id)).toEqual([
      "mark-unread",
      "regenerate-title",
      "organize-menu",
      "hand-off-menu",
      "copy-thread",
      "copy-thread-id",
      "auto-settle",
      "archive",
    ]);
    expect(leafIds(laidOut).toSorted()).toEqual(
      [
        ...full.direct,
        ...full.secondary,
        ...full.organize,
        ...full.handOff,
        ...full.trailing,
        ...full.destructive,
      ]
        .map((action) => action.id!)
        .toSorted(),
    );

    // A group with one entry shows that entry directly instead of a one-item submenu.
    const singleChild = layoutThreadListRowMenuActions({
      ...full,
      organize: actions("arrange"),
      handOff: actions("continue-elsewhere"),
    });
    expect(
      singleChild.find((action) => action.id === "more")?.subactions?.map((a) => a.id),
    ).toEqual([
      "mark-unread",
      "regenerate-title",
      "arrange",
      "continue-elsewhere",
      "copy-thread",
      "copy-thread-id",
      "auto-settle",
      "archive",
    ]);

    // More itself collapses when only one secondary entry exists, and omits when empty.
    const singleMore = layoutThreadListRowMenuActions({
      direct: actions("settle"),
      trailing: actions("copy-thread"),
      destructive: actions("delete"),
    });
    expect(singleMore.map((action) => action.id)).toEqual(["settle", "copy-thread", "delete"]);

    const minimal = layoutThreadListRowMenuActions({
      direct: actions("settle"),
      destructive: actions("delete"),
    });
    expect(minimal.map((action) => action.id)).toEqual(["settle", "delete"]);
  });
});

describe("resolveThreadListStatus", () => {
  it.each(["failed", "completed"] as const)(
    "preserves a cached %s outcome while disconnected",
    (status) => {
      const thread = presentThreadShell(
        environmentId,
        makeRawThreadShell({
          status,
          latestRunId: RunId.make("run-ended"),
          latestRunCompletedAt: DateTime.makeUnsafe(NOW),
          lastVisitedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
        }),
      );
      const disconnected = { ...thread, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(status === "failed" ? "failed" : "ready");
      expect(threadHasUnseenCompletion(disconnected)).toBe(threadHasUnseenCompletion(thread));
    },
  );

  it.each([
    ["connecting", "connecting"],
    ["reconnecting", "reconnecting"],
    ["offline", "offline"],
    ["connected", "working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, expected) => {
      const thread = makeThread({
        id: ThreadId.make("disconnected"),
        title: "Disconnected",
        runtime: {
          status: "running",
          activeRunId: RunId.make("run-disconnected"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: NOW,
        },
        connectionPhase,
      });
      expect(resolveThreadListStatus(thread)).toBe(expected);
      expect(resolveThreadListStatus({ ...thread, hasPendingApprovals: true })).toBe("approval");
      expect(resolveThreadListStatus({ ...thread, hasPendingUserInput: true })).toBe("input");
    },
  );

  it("presents decoded thread waits as Waiting while preserving requests and older servers", () => {
    const raw = makeRawThreadShell({
      status: "running",
      activeRunId: RunId.make("run-wait"),
      latestRunId: RunId.make("run-wait"),
    });
    const present = (shell: unknown) => presentThreadShell(environmentId, decodeThreadShell(shell));

    expect(resolveThreadListStatus(present(raw))).toBe("working");
    const blocked = present({ ...raw, blockedOnThreadWait: true });
    expect(
      resolveThreadListStatus({
        ...blocked,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
      }),
    ).toBe("approval");
    expect(resolveThreadListStatus({ ...blocked, hasPendingUserInput: true })).toBe("input");
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadListStatus(present({ ...raw, blockedOnThreadWait: false }))).toBe(
      "working",
    );
  });

  it("settles a failure the user opened to ready in the row, keeping the raw status", () => {
    const failed = presentThreadShell(
      environmentId,
      makeRawThreadShell({
        status: "failed",
        latestRunId: RunId.make("run-failed"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
        lastVisitedAt: DateTime.makeUnsafe(NOW),
      }),
    );

    expect(resolveThreadListStatus(failed)).toBe("failed");
    expect(resolveThreadListRowStatus(failed)).toBe("ready");
    expect(resolveThreadListRowStatus({ ...failed, lastVisitedAt: null })).toBe("failed");
  });

  it("shows a waiting guest message as Request, after the agent's own requests", () => {
    const thread = presentThreadShell(
      environmentId,
      decodeThreadShell(makeRawThreadShell({ status: "running" })),
    );
    const guest = { ...thread, pendingGuestMessageCount: 1 };

    expect(resolveThreadListStatus(guest)).toBe("request");
    expect(resolveThreadListStatus({ ...guest, hasPendingUserInput: true })).toBe("input");
    expect(resolveThreadListStatus({ ...guest, hasPendingApprovals: true })).toBe("approval");
  });

  it.each([
    { roster: "dev server", task: { kind: "command" }, status: "ready" },
    { roster: "awaited command", task: { kind: "command", awaited: true }, status: "waiting" },
  ] as const)(
    "presents an unseen completion with a $roster roster as $status",
    ({ task, status }) => {
      const thread = presentThreadShell(
        environmentId,
        makeRawThreadShell({
          latestRunId: RunId.make("run-background-completion"),
          status: "completed",
          latestRunCompletedAt: DateTime.makeUnsafe(NOW),
          lastVisitedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
          pendingBackgroundTasks: [{ taskId: "background-work", ...task }],
        }),
      );

      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(threadHasUnseenCompletion(thread)).toBe(true);
    },
  );

  it.each(["interrupted", "cancelled"] as const)(
    "does not present a %s run as an unseen completion",
    (status) => {
      const thread = presentThreadShell(
        environmentId,
        makeRawThreadShell({
          latestRunId: RunId.make("run-stopped"),
          status,
          latestRunCompletedAt: DateTime.makeUnsafe(NOW),
          lastVisitedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
        }),
      );

      expect(threadHasUnseenCompletion(thread)).toBe(false);
    },
  );
});

describe("search lists ranked matches", () => {
  const matchKey = (id: string) =>
    threadSearchMatchKey({ environmentId, threadId: ThreadId.make(id) });

  it("lists matches by rank across shelves, then threads listed for their messages", () => {
    const layout = buildThreadListItems({
      threads: [
        makeThread({ id: ThreadId.make("notes"), title: "Deploy notes" }),
        makeThread({ id: ThreadId.make("mentioned"), title: "Weekly notes" }),
        makeThread({ id: ThreadId.make("exact"), title: "Deploy", settledOverride: "settled" }),
      ],
      environmentId: null,
      searchQuery: "deploy",
      messageMatches: new Map([
        [matchKey("mentioned"), {}],
        [matchKey("notes"), {}],
      ]),
      settledShelfExpanded: false,
      now: NOW,
    });
    // The exact title leads even from a collapsed Settled shelf, and keeps its look.
    expect(layout.items.map((item) => [item.thread.id, item.variant])).toEqual([
      ["exact", "slim"],
      ["notes", "card"],
      ["mentioned", "card"],
    ]);
    expect([...layout.contentOnlyThreadKeys]).toEqual([matchKey("mentioned")]);
  });
});

describe("getThreadListOrderedSection", () => {
  it("uses each saved order and excludes settled, snoozed, and archived rows", () => {
    const threads = [
      makeThread({ id: ThreadId.make("active-later"), title: "Later", activeOrderKey: "t" }),
      makeThread({ id: ThreadId.make("active-first"), title: "First", activeOrderKey: "f" }),
      makeThread({ id: ThreadId.make("active-new"), title: "New" }),
      makeThread({
        id: ThreadId.make("pinned-later"),
        title: "Pinned later",
        pinnedAt: NOW,
        pinOrderKey: "t",
        activeOrderKey: "f",
      }),
      makeThread({
        id: ThreadId.make("pinned-first"),
        title: "Pinned first",
        pinnedAt: NOW,
        pinOrderKey: "f",
        activeOrderKey: "t",
        group: { id: "g", name: "Group" },
      }),
      // Listed under Pinned with its group, so neither section can move it.
      makeThread({
        id: ThreadId.make("pinned-group-member"),
        title: "Pinned group member",
        group: { id: "g", name: "Group" },
      }),
      makeThread({ id: ThreadId.make("settled"), title: "Settled", settledOverride: "settled" }),
      makeThread({ id: ThreadId.make("archived"), title: "Archived", archivedAt: NOW }),
      makeThread({
        id: ThreadId.make("snoozed"),
        title: "Snoozed",
        snoozedUntil: "2026-06-03T10:00:00.000Z",
        snoozedAt: NOW,
      }),
      makeThread({
        id: ThreadId.make("pinned-snoozed"),
        title: "Pinned snoozed",
        pinnedAt: NOW,
        snoozedUntil: "2026-06-03T10:00:00.000Z",
        snoozedAt: NOW,
      }),
    ];
    expect(
      getThreadListOrderedSection({ threads, section: "active", now: NOW }).map(
        (thread) => thread.id,
      ),
    ).toEqual(["active-new", "active-first", "active-later"]);
    expect(
      getThreadListOrderedSection({ threads, section: "pinned", now: NOW }).map(
        (thread) => thread.id,
      ),
    ).toEqual(["pinned-first", "pinned-later"]);
  });
});

describe("buildThreadListItems", () => {
  it("hides snoozed threads and counts them — visibility parity with web", () => {
    const layout = buildThreadListItems({
      threads: [
        makeThread({ id: ThreadId.make("active"), title: "Active" }),
        makeThread({
          id: ThreadId.make("snoozed"),
          title: "Snoozed",
          snoozedUntil: "2026-06-03T09:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("woken"),
          title: "Woken",
          snoozedUntil: "2026-06-01T18:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual(["active", "woken"]);
    expect(layout.snoozedCount).toBe(1);
  });

  it("builds snoozed rows between active and settled when the shelf is expanded", () => {
    const layout = buildThreadListItems({
      threads: [
        makeThread({ id: ThreadId.make("active"), title: "Active" }),
        makeThread({
          id: ThreadId.make("settled"),
          title: "Settled",
          settledOverride: "settled",
          settledAt: NOW,
        }),
        makeThread({
          id: ThreadId.make("later"),
          title: "Wakes later",
          snoozedUntil: "2026-06-03T09:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("sooner"),
          title: "Wakes sooner",
          snoozedUntil: "2026-06-02T09:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      snoozedShelfExpanded: true,
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "active",
      "sooner",
      "later",
      "settled",
    ]);
    expect(layout.items.map((item) => item.snoozed)).toEqual([false, true, true, false]);
    expect(layout.snoozedShelfHeaderIndex).toBe(1);
    expect(layout.snoozedCount).toBe(2);
  });

  it("partitions settled threads into a slim shelf", () => {
    const layout = buildThreadListItems({
      threads: [
        makeThread({ id: ThreadId.make("active"), title: "Active" }),
        makeThread({
          id: ThreadId.make("settled"),
          title: "Settled",
          settledOverride: "settled",
          settledAt: NOW,
        }),
        makeThread({
          id: ThreadId.make("settled-2"),
          title: "Settled 2",
          settledOverride: "settled",
          settledAt: NOW,
        }),
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant])).toEqual([
      ["active", "card"],
      ["settled", "slim"],
      ["settled-2", "slim"],
    ]);
    expect(layout.items.map((item) => item.isLast)).toEqual([false, false, true]);
    expect(layout.settledCount).toBe(2);
    expect(layout.settledShelfHeaderIndex).toBe(1);
  });

  it("keeps settled threads in the tail and filters by search query", () => {
    const { items } = buildThreadListItems({
      threads: [
        makeThread({ id: ThreadId.make("match"), title: "Fix login bug" }),
        makeThread({ id: ThreadId.make("miss"), title: "Greeting" }),
        makeThread({
          id: ThreadId.make("settled"),
          title: "Fix login again",
          settledOverride: "settled",
          settledAt: NOW,
        }),
      ],
      environmentId: null,
      searchQuery: "login",
      now: NOW,
    });

    expect(items.map((item) => [item.thread.id, item.variant])).toEqual([
      ["match", "card"],
      ["settled", "slim"],
    ]);
  });

  it("scopes the flat list to every environment member of a logical project", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const projectId = ProjectId.make("project-1");
    const { items } = buildThreadListItems({
      threads: [
        makeThread({ id: ThreadId.make("local"), projectId, title: "Local" }),
        makeThread({
          environmentId: remoteEnvironmentId,
          id: ThreadId.make("remote"),
          projectId,
          title: "Remote",
        }),
      ],
      environmentId: null,
      projectRefs: [
        { environmentId, projectId },
        { environmentId: remoteEnvironmentId, projectId },
      ],
      searchQuery: "",
      now: NOW,
    });

    expect(items.map((item) => item.thread.id)).toEqual(["local", "remote"]);
  });
});

describe("buildThreadListItems settled paging", () => {
  it("caps the settled tail at settledLimit and reports the hidden count", () => {
    const threads = [
      makeThread({ id: ThreadId.make("active"), title: "Active" }),
      ...Array.from({ length: 4 }, (_, index) =>
        makeThread({
          id: ThreadId.make(`settled-${index}`),
          title: `Settled ${index}`,
          settledOverride: "settled",
          settledAt: `2026-06-01T0${index}:10:00.000Z`,
          latestUserMessageAt: `2026-06-01T0${index}:00:00.000Z`,
          latestRun: {
            runId: RunId.make(`run-${index}`),
            status: "completed",
            requestedAt: `2026-06-01T0${index}:00:00.000Z`,
            startedAt: `2026-06-01T0${index}:00:00.000Z`,
            completedAt: `2026-06-01T0${index}:10:00.000Z`,
            assistantMessageId: null,
          },
        }),
      ),
    ];

    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      settledLimit: 2,
      now: NOW,
    });

    expect(layout.hiddenSettledCount).toBe(2);
    expect(layout.items.filter((item) => item.variant === "slim")).toHaveLength(2);
    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "active",
      "settled-3",
      "settled-2",
    ]);
  });

  it("pages a large group by thread and keeps the rows it showed when older members load", () => {
    const group = { id: "g", name: "Group" };
    const modelSelection = makeRawThreadShell({}).modelSelection;
    const settled = (id: string, minute: number, grouped = false) =>
      makeThread({
        id: ThreadId.make(id),
        title: id,
        modelSelection,
        settledOverride: "settled",
        settledAt: new Date(Date.UTC(2026, 4, 1, 0, minute)).toISOString(),
        ...(grouped ? { group } : {}),
      });
    const shown = [settled("g-new", 99, true), settled("a", 98), settled("b", 97)];
    const older = Array.from({ length: 40 }, (_, index) => settled(`g-${index}`, index, true));
    const page = (settledLimit: number, selected?: string) => {
      const layout = buildThreadListItems({
        threads: [...shown, ...older],
        environmentId: null,
        searchQuery: "",
        settledLimit,
        now: NOW,
        ...(selected ? { selectedThreadKey: `${environmentId}:${selected}` } : {}),
        toggledGroupKeys: new Set(["settled:g"]),
      });
      return { layout, ids: layout.items.map((item) => item.thread.id) };
    };

    // The group's 40 older members do not join the page or push "a" and "b" off it.
    const first = page(3);
    expect(first.ids).toEqual(["g-new", "a", "b"]);
    expect(first.layout.hiddenSettledCount).toBe(40);
    expect(first.layout.groupHeadings?.[0]?.heading).toMatchObject({ count: 1, partial: true });
    // Show more adds threads in settled order; members gather under the one heading.
    expect(page(5).ids).toEqual(["g-new", "g-39", "g-38", "a", "b"]);
    // The open thread stays listed with its group when it is below the page.
    expect(page(3, "g-0").ids).toEqual(["g-new", "g-0", "a", "b"]);
  });

  it("lists only loaded settled rows and counts the threads the shell left out", () => {
    const settled = (index: number) =>
      makeThread({
        id: ThreadId.make(`settled-${index}`),
        title: `Settled ${index}`,
        settledOverride: "settled",
        settledAt: `2026-06-0${index}T00:00:00.000Z`,
      });
    const threads = [settled(1), settled(2), settled(3)];
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      settledLimit: 10,
      now: NOW,
      // settled-1 came back mid-session, below the loaded range; the route keeps it visible.
      isListedSettled: (thread) => thread.id !== "settled-1",
      unloadedSettledCount: 40,
      selectedThreadKey: `${threads[0]!.environmentId}:settled-1`,
    });
    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "settled-3",
      "settled-2",
      "settled-1",
    ]);
    expect(layout.settledCount).toBe(43);
    expect(layout.hiddenSettledCount).toBe(40);

    // A scope whose settled threads are all older still shows its Settled header.
    const unloadedOnly = buildThreadListItems({
      threads: [],
      environmentId: null,
      searchQuery: "",
      settledLimit: 10,
      now: NOW,
      unloadedSettledCount: 5,
    });
    expect(unloadedOnly.settledCount).toBe(5);
    expect(unloadedOnly.settledShelfHeaderIndex).toBe(0);
  });
});

describe("buildThreadListItems settled sort reuse", () => {
  function makeSettled(
    id: string,
    settledAt: string,
    overrides: Partial<EnvironmentThreadShell> = {},
  ): EnvironmentThreadShell {
    return makeThread({
      id: ThreadId.make(id),
      title: id,
      settledOverride: "settled",
      settledAt,
      ...overrides,
    });
  }

  function settledOrder(
    threads: ReadonlyArray<EnvironmentThreadShell>,
    scope: EnvironmentId | null = null,
  ) {
    return buildThreadListItems({
      threads,
      environmentId: scope,
      searchQuery: "",
      now: NOW,
    })
      .items.filter((item) => item.variant === "slim")
      .map((item) => `${item.thread.environmentId}:${item.thread.id}`);
  }

  const older = makeSettled("older", "2026-06-01T01:00:00.000Z");
  const newer = makeSettled("newer", "2026-06-01T03:00:00.000Z");
  const middle = makeSettled("middle", "2026-06-01T02:00:00.000Z");

  it("re-sorts when a settled row is replaced, added, or removed", () => {
    expect(settledOrder([older, newer])).toEqual([
      `${environmentId}:newer`,
      `${environmentId}:older`,
    ]);
    const resettledOlder = makeSettled("older", "2026-06-01T04:00:00.000Z");
    expect(settledOrder([resettledOlder, newer])).toEqual([
      `${environmentId}:older`,
      `${environmentId}:newer`,
    ]);
    expect(settledOrder([resettledOlder, newer, middle])).toEqual([
      `${environmentId}:older`,
      `${environmentId}:newer`,
      `${environmentId}:middle`,
    ]);
    expect(settledOrder([newer, middle])).toEqual([
      `${environmentId}:newer`,
      `${environmentId}:middle`,
    ]);
  });
});

function makePendingTask(id: string): PendingNewTask {
  const creation = {
    projectId: ProjectId.make("project-1"),
    workspaceMode: "worktree" as const,
    branch: null,
    worktreePath: null,
  };
  return {
    kind: "pending",
    key: `pending-task:${id}`,
    environmentId,
    projectId: creation.projectId,
    projectTitle: undefined,
    projectCwd: undefined,
    branch: null,
    title: id,
    createdAt: NOW,
    message: {
      environmentId,
      threadId: ThreadId.make(`thread-${id}`),
      messageId: MessageId.make(id),
      commandId: CommandId.make(`command-${id}`),
      text: id,
      attachments: [],
      createdAt: NOW,
      creation,
    },
    creation,
  };
}

describe("buildThreadListRowItems", () => {
  const layout = buildThreadListItems({
    threads: [
      makeThread({ id: ThreadId.make("active"), title: "active" }),
      makeThread({
        id: ThreadId.make("settled"),
        title: "settled",
        settledOverride: "settled",
        settledAt: NOW,
      }),
    ],
    environmentId: null,
    searchQuery: "",
    now: NOW,
  });

  it("leads the list with unsent drafts and queued tasks, preserving section dividers", () => {
    const items = buildThreadListRowItems<PendingNewTask>({
      items: layout.items,
      pendingTasks: [
        {
          kind: "draft",
          key: "draft-task:new-task:unsent",
          environmentId,
          projectId: ProjectId.make("project-1"),
          projectTitle: undefined,
          projectCwd: undefined,
          title: "unsent",
          createdAt: NOW,
          draftKey: "new-task:unsent",
          draft: {
            text: "unsent",
            attachments: [],
            project: { environmentId, projectId: ProjectId.make("project-1"), createdAt: NOW },
          },
        },
        makePendingTask("queued-1"),
        makePendingTask("queued-2"),
      ],
      settledCount: layout.settledCount,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
    });

    expect(
      items.map((item) =>
        item.type === "list-pending"
          ? item.pendingTask.title
          : item.type === "list-thread"
            ? item.item.thread.id
            : item.type === "list-snoozed-shelf"
              ? "snoozed-shelf"
              : "settled-shelf",
      ),
    ).toEqual(["unsent", "queued-1", "queued-2", "active", "settled-shelf", "settled"]);
    expect(threadJumpTarget(items, "thread.jump.1")).toMatchObject({
      pendingTask: { draftKey: "new-task:unsent" },
    });
    expect(
      items.flatMap((item) => (item.type === "list-pending" ? [item.showPendingDivider] : [])),
    ).toEqual([true, false, false]);
    expect(
      items.map((item) =>
        item.type === "list-thread" || item.type === "list-pending"
          ? item.showTrailingDivider
          : null,
      ),
    ).toEqual([true, true, true, false, null, false]);
  });

  it("translates each elapsed time once per build and parses unchanged rows once", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    try {
      const items = Array.from({ length: 30 }, (_, index) => ({
        thread: makeThread({
          id: ThreadId.make(`settled-${index}`),
          title: `settled ${index}`,
          settledOverride: "settled",
          settledAt: "2026-06-01T21:00:00.000Z",
          updatedAt: "2026-06-01T21:00:00.000Z",
        }),
        variant: "slim" as const,
        snoozed: false,
        pinned: false,
        wokeAt: null,
        isLast: false,
      }));
      let resolutions = 0;
      const resolve: MessageResolver = (message) => {
        resolutions += 1;
        return mSource(message);
      };
      const build = () =>
        buildThreadListRowItems({ items, pendingTasks: [], resolve }).flatMap((row) =>
          row.type === "list-thread" ? [row.timeLabel] : [],
        );

      expect(build()).toEqual(Array(30).fill("3h"));
      const anHourLater = Date.parse(NOW) + 3_600_000;
      const parse = vi.spyOn(Date, "parse");
      vi.setSystemTime(anHourLater);
      expect(build()).toEqual(Array(30).fill("4h"));
      expect(
        resolutions,
        "redundant elapsed time translations: one per distinct label per build",
      ).toBe(2);
      expect(parse, "unchanged rows reparsed their timestamps").not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

describe("pending mobile thread moves", () => {
  function fixture(section: "active" | "pinned" = "active") {
    const rows = ["a", "b", "c"].map((id, index) =>
      makeThread({
        id: ThreadId.make(id),
        title: id === "a" ? "hidden" : "match",
        createdAt: `2026-06-01T0${3 - index}:00:00.000Z`,
        pinnedAt: section === "pinned" ? `2026-06-01T0${3 - index}:00:00.000Z` : null,
      }),
    );
    const ordered = getThreadListOrderedSection({ threads: rows, section, now: NOW });
    const orderedIds = ordered.map((row) => `${row.environmentId}:${row.id}`);
    const movedId = orderedIds[2]!;
    const assignments = planPinnedReorder({
      orderedIds: orderedIds.toSpliced(2, 1).toSpliced(1, 0, movedId),
      keysById: new Map(orderedIds.map((id) => [id, null])),
      movedId,
    })!;
    const pending = createPendingThreadOrder({
      section,
      ordered,
      movedId,
      direction: "up",
      assignments,
    });
    const update = (current: EnvironmentThreadShell[], assignment: (typeof assignments)[number]) =>
      current.map((row) =>
        `${row.environmentId}:${row.id}` === assignment.id
          ? {
              ...row,
              [section === "pinned" ? "pinOrderKey" : "activeOrderKey"]: assignment.orderKey,
            }
          : row,
      );
    return { rows, assignments, pending, update };
  }

  function layout(
    rows: EnvironmentThreadShell[],
    pendingOrder: PendingThreadOrder | null,
    searchQuery = "",
  ) {
    return buildThreadListItems({
      threads: rows,
      pendingOrder,
      environmentId: null,
      searchQuery,
      now: NOW,
    }).items.map((item) => item.thread.id);
  }

  it.each(["active"] as const)(
    "holds %s order through every intermediate key upsert",
    (section) => {
      const { rows, assignments, pending, update } = fixture(section);
      let current = rows;
      let hold: PendingThreadOrder | null = pending;
      const desired = pending.orderedIds.map((id) => id.split(":")[1]);
      expect(layout(current, hold)).toEqual(desired);
      for (const assignment of assignments) {
        current = update(current, assignment);
        hold = reconcilePendingThreadOrder(
          hold!,
          getThreadListOrderedSection({ threads: current, section, now: NOW }),
        );
        expect(hold).not.toBeNull();
        expect(layout(current, hold)).toEqual(desired);
      }
      expect(reconcilePendingThreadOrder({ ...hold!, commandsComplete: true }, current)).toBeNull();
      expect(layout(current, null)).toEqual(desired);
    },
  );

  it("releases for real section membership and foreign key changes", () => {
    const { rows, pending } = fixture();
    expect(reconcilePendingThreadOrder(pending, rows.slice(1))).toBeNull();
    const newRow = makeThread({ id: ThreadId.make("new"), title: "new" });
    expect(reconcilePendingThreadOrder(pending, [...rows, newRow])).toBeNull();
    expect(
      reconcilePendingThreadOrder(
        pending,
        rows.map((row, index) => (index === 0 ? { ...row, activeOrderKey: "zz" } : row)),
      ),
    ).toBeNull();
    const settled = rows.map((row, index) =>
      index === 0 ? { ...row, settledOverride: "settled" as const } : row,
    );
    expect(layout(settled, pending)).toEqual(layout(settled, null));
  });

  it("moves a pinned group member up past the visible row above it", () => {
    const group = { id: "g", name: "Group" };
    const modelSelection = makeRawThreadShell({}).modelSelection;
    const pinned = { modelSelection, pinnedAt: NOW };
    const rows = [
      makeThread({ ...pinned, id: ThreadId.make("A"), title: "A", group, pinOrderKey: "a" }),
      makeThread({ ...pinned, id: ThreadId.make("C"), title: "C", pinOrderKey: "b" }),
      makeThread({ ...pinned, id: ThreadId.make("B"), title: "B", group, pinOrderKey: "c" }),
    ];
    const ordered = getThreadListOrderedSection({ threads: rows, section: "pinned", now: NOW });
    const movedId = `${environmentId}:B`;
    const assignments = createThreadMovePlanner({
      ordered,
      allThreads: rows,
      section: "pinned",
      reorderableEnvironmentIds: new Set([environmentId]),
    })(movedId, "up")!;
    const pending = createPendingThreadOrder({
      section: "pinned",
      ordered,
      movedId,
      direction: "up",
      assignments,
    });
    const saved = rows.map((row) => ({
      ...row,
      pinOrderKey:
        assignments.find((a) => a.id === `${row.environmentId}:${row.id}`)?.orderKey ??
        row.pinOrderKey,
    }));
    expect(layout(rows, pending)).toEqual(["B", "A", "C"]);
    expect(layout(saved, null)).toEqual(["B", "A", "C"]);
  });

  it("moves an active group member down past a later member, then lists new members below", () => {
    const group = { id: "g", name: "Group" };
    const modelSelection = makeRawThreadShell({}).modelSelection;
    const member = (id: string, minute: number) =>
      makeThread({
        id: ThreadId.make(id),
        title: id,
        group,
        modelSelection,
        createdAt: `2026-06-01T09:0${minute}:00.000Z`,
      });
    const rows = [member("A", 1), member("B", 2), member("C", 3)];
    const ordered = getThreadListOrderedSection({ threads: rows, section: "active", now: NOW });
    const assignments = createThreadMovePlanner({
      ordered,
      allThreads: rows,
      section: "active",
      reorderableEnvironmentIds: new Set([environmentId]),
    })(`${environmentId}:B`, "down")!;
    // The server dates each move, so the move does not drag members created before it.
    const saved = rows.map((row) => {
      const moved = assignments.find((a) => a.id === `${row.environmentId}:${row.id}`);
      return moved ? { ...row, activeOrderKey: moved.orderKey, activeOrderAt: NOW } : row;
    });
    expect(layout(saved, null)).toEqual(["A", "C", "B"]);
    const later = { ...member("D", 4), createdAt: "2026-06-02T01:00:00.000Z" };
    expect(layout([...saved, later], null)).toEqual(["A", "C", "B", "D"]);
  });

  it("lists a thread created after a move to the top of Active above the moved thread", () => {
    const modelSelection = makeRawThreadShell({}).modelSelection;
    const thread = (id: string, createdAt: string) =>
      makeThread({ id: ThreadId.make(id), title: id, modelSelection, createdAt });
    const rows = [thread("A", "2026-06-01T09:00:00.000Z"), thread("B", "2026-06-01T10:00:00.000Z")];
    const ordered = getThreadListOrderedSection({ threads: rows, section: "active", now: NOW });
    const movedAt = "2026-06-01T11:00:00.000Z";
    vi.useFakeTimers();
    vi.setSystemTime(movedAt);
    try {
      const assignments = createThreadMovePlanner({
        ordered,
        allThreads: rows,
        section: "active",
        reorderableEnvironmentIds: new Set([environmentId]),
      })(`${environmentId}:A`, "up")!;
      const saved = rows.map((row) => {
        const moved = assignments.find((a) => a.id === `${row.environmentId}:${row.id}`);
        return moved ? { ...row, activeOrderKey: moved.orderKey, activeOrderAt: movedAt } : row;
      });
      expect(layout(saved, null)).toEqual(["A", "B"]);
      const later = thread("C", "2026-06-01T11:05:00.000Z");
      expect(layout([...saved, later], null)).toEqual(["C", "A", "B"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("thread drag destinations", () => {
  it("moves across multiple rows while keeping hidden anchors in place", () => {
    expect(
      threadOrderAfterMove(["a", "hidden", "b", "c"], "c", {
        targetId: "a",
        placement: "before",
      }),
    ).toEqual(["c", "a", "hidden", "b"]);
    expect(
      threadOrderAfterMove(["a", "hidden", "b", "c"], "a", {
        targetId: "b",
        placement: "after",
      }),
    ).toEqual(["hidden", "b", "a", "c"]);
  });

  it.each(["pinned"] as const)(
    "persists a dropped %s row and holds its order until confirmed",
    (section) => {
      const ordered = ["a", "b", "c", "d"].map((id) =>
        makeThread({
          id: ThreadId.make(id),
          title: id,
          pinnedAt: section === "pinned" ? NOW : null,
        }),
      );
      const ids = ordered.map((row) => `${row.environmentId}:${row.id}`);
      const direction = { targetId: ids[0]!, placement: "before" as const };
      const assignments = createThreadMovePlanner({
        ordered,
        section,
        reorderableEnvironmentIds: new Set([environmentId]),
      })(ids[3]!, direction)!;
      const pending = createPendingThreadOrder({
        section,
        ordered,
        movedId: ids[3]!,
        direction,
        assignments,
      });
      expect(pending.orderedIds).toEqual([ids[3], ids[0], ids[1], ids[2]]);
      const field = section === "pinned" ? "pinOrderKey" : "activeOrderKey";
      const confirmed = ordered.map((row) => ({
        ...row,
        [field]:
          assignments.find((a) => a.id === `${row.environmentId}:${row.id}`)?.orderKey ??
          row[field],
      }));
      expect(
        getThreadListOrderedSection({ threads: confirmed, section, now: NOW }).map(
          (row) => `${row.environmentId}:${row.id}`,
        ),
      ).toEqual(pending.orderedIds);
      expect(
        reconcilePendingThreadOrder({ ...pending, commandsComplete: true }, confirmed),
      ).toBeNull();
    },
  );
});

describe("cross-section thread drops", () => {
  it.each(["pinned"] as const)("inserts into an empty %s section", (section) => {
    const thread = makeThread({ id: ThreadId.make("source"), title: "source" });
    const id = `${thread.environmentId}:${thread.id}`;
    const destination = { section, targetId: null, placement: "before" as const };
    expect(threadOrderAfterMove([], id, destination)).toEqual([id]);
    const plan = createThreadMovePlanner({
      ordered: [],
      allThreads: [thread],
      section,
      reorderableEnvironmentIds: new Set([environmentId]),
    })(id, destination);
    expect(plan).toHaveLength(1);
    expect(plan![0]!.id).toBe(id);
  });
  it("places an incoming row between existing anchors without rewriting them", () => {
    const a = makeThread({ id: ThreadId.make("a"), title: "a", pinOrderKey: "h" });
    const b = makeThread({ id: ThreadId.make("b"), title: "b", pinOrderKey: "z" });
    const source = makeThread({ id: ThreadId.make("source"), title: "source" });
    const id = `${environmentId}:source`;
    const destination = {
      section: "pinned" as const,
      targetId: `${environmentId}:b`,
      placement: "before" as const,
    };
    const plan = createThreadMovePlanner({
      ordered: [a, b],
      allThreads: [a, b, source],
      section: "pinned",
      reorderableEnvironmentIds: new Set([environmentId]),
    })(id, destination);
    expect(plan).toHaveLength(1);
    expect(plan![0]!.orderKey > "h" && plan![0]!.orderKey < "z").toBe(true);
    expect(
      threadOrderAfterMove([`${environmentId}:a`, `${environmentId}:b`], id, destination),
    ).toEqual([`${environmentId}:a`, id, `${environmentId}:b`]);
  });
  it("clears pinning, settlement and snooze when returning a parked thread to Active", () => {
    const thread = makeThread({
      id: ThreadId.make("parked"),
      title: "parked",
      pinnedAt: NOW,
      settledOverride: "settled",
      snoozedAt: NOW,
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    });
    expect(threadDropLifecycle(thread, "active", NOW)).toEqual({
      pin: false,
      unpin: true,
      unsettle: true,
      unsnooze: true,
    });
    expect(threadDropLifecycle(thread, "pinned", NOW)).toEqual({
      pin: true,
      unpin: false,
      unsettle: false,
      unsnooze: false,
    });
  });
});

it("excludes subagents from navigation, search and ordering while retaining user forks", () => {
  const root = makeThread({ id: ThreadId.make("root"), title: "Root" });
  const child = makeThread({
    id: ThreadId.make("child"),
    title: "Child",
    lineage: { parentThreadId: root.id, rootThreadId: root.id, relationshipToParent: "subagent" },
  });
  const fork = makeThread({
    id: ThreadId.make("fork"),
    title: "Fork",
    lineage: { parentThreadId: root.id, rootThreadId: root.id, relationshipToParent: "fork" },
  });
  const threads = [root, child, fork];
  expect(
    buildThreadListItems({ threads, environmentId: null, searchQuery: "", now: NOW }).items.map(
      (item) => item.thread.id,
    ),
  ).toEqual([fork.id, root.id]);
  expect(
    buildThreadListItems({ threads, environmentId: null, searchQuery: "Child", now: NOW }).items,
  ).toEqual([]);
  expect(
    getThreadListOrderedSection({ threads, section: "active", now: NOW }).map(
      (thread) => thread.id,
    ),
  ).toEqual([fork.id, root.id]);
});

const BASE_MS = Date.parse(NOW);
const isoAt = (ms: number) => new Date(ms).toISOString();
const MINUTE_MS = 60_000;

describe("threadListRowsAreEqual", () => {
  const thread = makeThread({
    id: ThreadId.make("eq"),
    title: "eq",
    latestUserMessageAt: isoAt(BASE_MS - 5 * MINUTE_MS),
  });
  const layout = buildThreadListItems({
    threads: [thread],
    environmentId: null,
    searchQuery: "",
    now: NOW,
  });
  const queued = makePendingTask("eq-queued");
  const build = () =>
    buildThreadListRowItems({
      items: layout.items,
      pendingTasks: [queued],
      snoozeLabelNow: NOW,
    });

  it("treats rebuilt wrappers over identical rows as equal and detects reorderSupported changes", () => {
    const first = build();
    const second = build();
    expect(first.length).toBe(second.length);
    for (let index = 0; index < first.length; index += 1) {
      expect(first[index]).not.toBe(second[index]);
      expect(threadListRowsAreEqual(first[index]!, second[index]!)).toBe(true);
    }
    const reorderable = buildThreadListRowItems({
      items: layout.items,
      pendingTasks: [queued],
      snoozeLabelNow: NOW,
      activeReorderEnvironmentIds: new Set([thread.environmentId]),
      workingShelfEnabled: false,
    });
    expect(threadListRowsAreEqual(first[0]!, reorderable[0]!)).toBe(true);
    expect(threadListRowsAreEqual(first[1]!, reorderable[1]!)).toBe(false);
    expect(first[1]).toMatchObject({ type: "list-thread", reorderSupported: false });
    expect(reorderable[1]).toMatchObject({ type: "list-thread", reorderSupported: true });
  });
});

describe("thread list Woke marker", () => {
  const wokeAt = isoAt(BASE_MS - MINUTE_MS);
  const thread = makeThread({
    id: ThreadId.make("woke"),
    title: "Woke",
    latestUserMessageAt: isoAt(BASE_MS - 90 * MINUTE_MS),
    snoozedAt: isoAt(BASE_MS - 60 * MINUTE_MS),
    snoozedUntil: wokeAt,
    lastVisitedAt: null,
  });

  it("keeps a timer wake through a plain visit until acknowledgement reaches its timestamp", () => {
    expect(resolveThreadListWokeAt(thread, { now: NOW })).toBe(wokeAt);
    expect(
      resolveThreadListWokeAt(
        { ...thread, lastVisitedAt: isoAt(BASE_MS - 30 * MINUTE_MS) },
        { now: NOW },
      ),
    ).toBe(wokeAt);
    expect(resolveThreadListWokeAt({ ...thread, lastVisitedAt: wokeAt }, { now: NOW })).toBeNull();
    expect(resolveThreadListWokeAt({ ...thread, lastVisitedAt: "invalid" }, { now: NOW })).toBe(
      wokeAt,
    );
  });
});

describe("Working section beta", () => {
  const running = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: NOW,
  };
  const finishedAt = (id: string, completedAt: string) =>
    makeThread({
      id: ThreadId.make(id),
      title: id,
      createdAt: "2026-06-01T00:00:00.000Z",
      latestRun: {
        runId: RunId.make(`run-${id}`),
        status: "completed",
        requestedAt: "2026-06-01T00:00:00.000Z",
        startedAt: "2026-06-01T00:00:00.000Z",
        completedAt,
        assistantMessageId: null,
      },
    });
  const threads = [
    finishedAt("finished-early", "2026-06-01T01:00:00.000Z"),
    finishedAt("finished-late", "2026-06-01T03:00:00.000Z"),
    makeThread({ id: ThreadId.make("working"), title: "working", runtime: running }),
    makeThread({
      id: ThreadId.make("asks-approval"),
      title: "asks-approval",
      createdAt: "2026-06-01T02:00:00.000Z",
      runtime: running,
      hasPendingApprovals: true,
    }),
    makeThread({
      id: ThreadId.make("pinned-working"),
      title: "pinned-working",
      runtime: running,
      pinnedAt: "2026-06-01T00:00:00.000Z",
    }),
  ];
  const build = (input: Partial<Parameters<typeof buildThreadListItems>[0]> = {}) =>
    buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      ...input,
    });
  const ids = (layout: ReturnType<typeof buildThreadListItems>) =>
    layout.items.map((item) => item.thread.id);

  it("moves a whole group to Working and back in place, and new members join", () => {
    const group = { id: "g", name: "Group" };
    const modelSelection = makeRawThreadShell({}).modelSelection;
    const member = (id: string, createdAt: string, input: Partial<EnvironmentThreadShell> = {}) =>
      makeThread({ id: ThreadId.make(id), title: id, group, modelSelection, createdAt, ...input });
    const origin = member("origin", "2026-06-01T09:00:00.000Z");
    const child = member("child", "2026-06-01T10:00:00.000Z");
    const remote = member("remote", "2026-06-01T11:00:00.000Z", {
      environmentId: EnvironmentId.make("remote"),
    });
    const newer = makeThread({
      id: ThreadId.make("newer"),
      title: "newer",
      // Created between the origin and its first child: the child must not lift the group past it.
      createdAt: "2026-06-01T09:30:00.000Z",
    });
    const older = makeThread({
      id: ThreadId.make("older"),
      title: "older",
      createdAt: "2026-06-01T08:00:00.000Z",
    });
    const run = (status: "running" | "completed") => ({
      runId: RunId.make("run-child"),
      status,
      requestedAt: NOW,
      startedAt: NOW,
      completedAt: status === "completed" ? NOW : null,
      assistantMessageId: null,
    });
    // 分组跟着在跑的成员走：任一在跑整组进 Working，最后一条停下或等输入，整组回原位。
    const busy = { runtime: running, latestRun: run("running") };
    const blocked = { ...busy, hasPendingApprovals: true };
    const done = { runtime: null, latestRun: run("completed") };
    const phases = [
      { child: busy, remote: {}, working: true },
      { child: busy, remote: busy, working: true },
      { child: done, remote: busy, working: true },
      { child: blocked, remote: {}, working: false },
      { child: blocked, remote: busy, working: true },
      { child: done, remote: done, working: false },
    ];
    for (const phase of phases) {
      const layout = build({
        threads: [
          older,
          { ...child, ...phase.child },
          newer,
          { ...remote, ...phase.remote },
          origin,
        ],
        workingShelfExpanded: true,
      });
      expect(layout.workingCount).toBe(phase.working ? 3 : 0);
      expect(ids(layout)).toEqual(
        phase.working
          ? ["newer", "older", "origin", "child", "remote"]
          : ["origin", "child", "remote", "newer", "older"],
      );
      expect(layout.groupHeadings?.map(({ heading }) => [heading.section, heading.count])).toEqual([
        [phase.working ? "working" : "active", 3],
      ]);
    }
    const listed = build({
      threads: [older, child, newer, remote, origin, member("latest", NOW)],
    });
    expect(ids(listed)).toEqual(["origin", "child", "remote", "latest", "newer", "older"]);
    expect(listed.items[0]?.outline?.differences).toMatchObject({ environment: true });
    // A settled origin still holds the group's place.
    const settled = build({
      threads: [older, child, newer, remote, { ...origin, settledOverride: "settled" }],
    });
    expect(ids(settled).slice(0, 4)).toEqual(["child", "remote", "newer", "older"]);
    // A pin keeps the whole group in Pinned.
    const pinnedGroup = build({ threads: [older, child, newer, { ...origin, pinnedAt: NOW }] });
    expect(pinnedGroup.items.map((item) => [item.thread.id, item.pinned])).toEqual([
      ["origin", true],
      ["child", false],
      ["newer", false],
      ["older", false],
    ]);
  });

  it("folds unpinned working threads into a collapsed shelf", () => {
    const layout = build();
    expect(ids(layout)).toEqual([
      "pinned-working",
      "finished-late",
      "asks-approval",
      "finished-early",
    ]);
    expect(layout.workingCount).toBe(1);
    expect(layout.workingShelfHeaderIndex).toBe(4);

    const off = build({ workingShelfEnabled: false });
    expect(ids(off)).toContain("working");
    expect(off.workingCount).toBe(0);
  });
});

describe("thread list search filtering and multi-environment metadata", () => {
  it("excludes remote delegates and departed copies when searching and matches project/environment labels", () => {
    const envBee = EnvironmentId.make("env-bee");
    const listed = makeThread({
      environmentId: envBee,
      id: ThreadId.make("listed"),
      title: "Fix compaction",
    });
    const remoteDelegate = makeThread({
      environmentId: envBee,
      id: ThreadId.make("delegate"),
      title: "Fix compaction",
      delegatedFrom: {
        environmentId,
        threadId: ThreadId.make("parent"),
        title: "Fix compaction",
      },
    });
    const departed = makeThread({
      environmentId: envBee,
      id: ThreadId.make("departed"),
      title: "Fix compaction",
      handoff: {
        handoffId: "h-1",
        state: "departed",
        environmentId,
        label: "Local",
        threadId: ThreadId.make("moved"),
      },
    });

    const layout = buildThreadListItems({
      threads: [listed, remoteDelegate, departed],
      environmentId: null,
      searchQuery: "beebox compaction",
      now: NOW,
      projectTitleByKey: new Map([[`${envBee}:${listed.projectId}`, "t3code"]]),
      environmentLabelById: new Map([
        [environmentId, "MacBook"],
        [envBee, "BeeBox"],
      ]),
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual(["listed"]);
  });
});

describe("thread multi-select state and bulk action planning", () => {
  it("tracks enter, toggle, select-all, prune, remove, and exit transitions", () => {
    expect(IDLE_THREAD_SELECTION).toEqual({ active: false });
    expect(toggleThreadSelection(IDLE_THREAD_SELECTION, "env:a")).toBe(IDLE_THREAD_SELECTION);
    expect(toggleSelectAllThreads(IDLE_THREAD_SELECTION, ["env:a"])).toBe(IDLE_THREAD_SELECTION);

    const entered = enterThreadSelection("env:a");
    expect(entered.active).toBe(true);
    expect(entered.active ? [...entered.selectedKeys] : []).toEqual(["env:a"]);

    const added = toggleThreadSelection(entered, "env:b");
    expect(added.active ? [...added.selectedKeys].toSorted() : []).toEqual(["env:a", "env:b"]);
    expect(areAllVisibleThreadsSelected(added, ["env:a", "env:b"])).toBe(true);

    const deselected = toggleSelectAllThreads(added, ["env:a", "env:b"]);
    expect(deselected.active).toBe(true);
    expect(deselected.active ? deselected.selectedKeys.size : -1).toBe(0);

    const selectedAll = toggleSelectAllThreads(deselected, ["env:a", "env:b", "env:c"]);
    expect(selectedAll.active ? [...selectedAll.selectedKeys].toSorted() : []).toEqual([
      "env:a",
      "env:b",
      "env:c",
    ]);

    const pruned = pruneThreadSelection(selectedAll, new Set(["env:a", "env:c"]));
    expect(pruned.active ? [...pruned.selectedKeys].toSorted() : []).toEqual(["env:a", "env:c"]);

    const deleting = beginThreadSelectionDelete(pruned);
    expect(deleting).toMatchObject({ active: true, phase: "deleting" });
    expect(toggleThreadSelection(deleting, "env:a")).toBe(deleting);
    expect(toggleSelectAllThreads(deleting, ["env:a", "env:c"])).toBe(deleting);

    const cancelled = finishThreadSelectionDelete(deleting, new Set(), new Set(["env:a", "env:c"]));
    expect(cancelled).toMatchObject({ active: true, phase: "selecting" });

    const partial = finishThreadSelectionDelete(
      beginThreadSelectionDelete(pruned),
      new Set(["env:a"]),
      new Set(["env:a", "env:c"]),
    );
    expect(
      partial.active && partial.phase === "selecting" ? [...partial.selectedKeys] : [],
    ).toEqual(["env:c"]);

    const finished = finishThreadSelectionDelete(
      beginThreadSelectionDelete(selectedAll),
      new Set(["env:a", "env:c"]),
      new Set(["env:a", "env:c"]),
    );
    expect(finished).toEqual({ active: false });

    expect(exitThreadSelection()).toEqual({ active: false });
  });

  it("resolves eligible bulk targets and primary/secondary actions across mixed thread states", () => {
    const legacyEnv = EnvironmentId.make("legacy");
    const triageOnlyEnv = EnvironmentId.make("triage-only");
    const readOnlyEnv = EnvironmentId.make("read-only");
    const completedRun = {
      runId: RunId.make("run-done"),
      status: "completed" as const,
      requestedAt: "2026-06-01T23:50:00.000Z",
      startedAt: "2026-06-01T23:50:00.000Z",
      completedAt: "2026-06-01T23:55:00.000Z",
      assistantMessageId: null,
    };

    const active = makeThread({
      id: ThreadId.make("active"),
      title: "Active",
      latestRun: completedRun,
    });
    const settled = makeThread({
      id: ThreadId.make("settled"),
      title: "Settled",
      settledOverride: "settled",
      settledAt: "2026-06-01T23:59:00.000Z",
      latestRun: completedRun,
    });
    const snoozed = makeThread({
      id: ThreadId.make("snoozed"),
      title: "Snoozed",
      snoozedUntil: "2026-06-03T00:00:00.000Z",
    });
    const pinnedWorking = makeThread({
      id: ThreadId.make("pinned-working"),
      title: "Pinned working",
      pinnedAt: "2026-06-01T20:00:00.000Z",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: NOW,
      },
    });
    const queued = makeThread({
      id: ThreadId.make("queued"),
      title: "Queued",
      settledOverride: "settled",
      settledAt: "2026-06-01T23:59:00.000Z",
    });
    const triageOnly = makeThread({
      id: ThreadId.make("triage-only"),
      environmentId: triageOnlyEnv,
      title: "Triage only",
      latestRun: completedRun,
    });
    const readOnly = makeThread({
      id: ThreadId.make("read-only"),
      environmentId: readOnlyEnv,
      title: "Read only",
    });
    const legacy = makeThread({
      id: ThreadId.make("legacy"),
      environmentId: legacyEnv,
      title: "Legacy",
    });

    const supported = new Set([environmentId, triageOnlyEnv, readOnlyEnv]);
    const plan = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
      resolveBulkThreadActions({
        threads,
        now: NOW,
        settlementEnvironmentIds: supported,
        snoozeEnvironmentIds: supported,
        pinningEnvironmentIds: supported,
        titleRegenerationEnvironmentIds: supported,
        canOperateEnvironment: (id) => id === environmentId || id === legacyEnv,
        isTriageAllowed: (id) => id !== readOnlyEnv,
        queuedThreadKeys: new Set([threadSelectionKey(queued)]),
      });

    const allSettled = plan([settled]);
    expect(allSettled.primaryAction).toBe("unsettle");
    expect(allSettled.secondaryAction).toBe("snooze");

    const allSnoozed = plan([snoozed]);
    expect(allSnoozed.primaryAction).toBe("settle");
    expect(allSnoozed.secondaryAction).toBe("unsnooze");

    const allLegacy = plan([legacy]);
    expect(allLegacy.primaryAction).toBe("archive");
    expect(allLegacy.settle).toEqual([]);
    expect(allLegacy.archive.map((thread) => thread.id)).toEqual(["legacy"]);

    const queuedOnly = plan([queued]);
    expect(queuedOnly.settle).toEqual([]);
    expect(queuedOnly.unsettle).toEqual([]);
    expect(queuedOnly.primaryAction).toBeNull();

    const mixed = plan([
      active,
      settled,
      snoozed,
      pinnedWorking,
      queued,
      triageOnly,
      readOnly,
      legacy,
    ]);
    expect(mixed.primaryAction).toBe("settle");
    expect(mixed.secondaryAction).toBe("snooze");
    expect(mixed.settle.map((thread) => thread.id)).toEqual([
      "active",
      "snoozed",
      "pinned-working",
      "triage-only",
    ]);
    expect(mixed.unsettle.map((thread) => thread.id)).toEqual(["settled"]);
    expect(mixed.snooze.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "pinned-working",
      "queued",
      "triage-only",
    ]);
    expect(mixed.unsnooze.map((thread) => thread.id)).toEqual(["snoozed"]);
    expect(mixed.pin.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "queued",
    ]);
    expect(mixed.unpin.map((thread) => thread.id)).toEqual(["pinned-working"]);
    expect(mixed.archive.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "queued",
      "legacy",
    ]);
    expect(mixed.markUnread.map((thread) => thread.id)).toEqual(["active", "settled"]);
    expect(mixed.delete.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "pinned-working",
      "queued",
      "legacy",
    ]);
  });
});

it.each([
  {
    label: "undated member, offline unrelated groups",
    move: "a2",
    direction: "up",
    keyed: false,
    offline: true,
    pinned: false,
  },
  {
    label: "B moves above A",
    move: "b1",
    direction: "up",
    keyed: true,
    offline: false,
    pinned: false,
  },
  {
    label: "Z moves down past A",
    move: "z1",
    direction: "down",
    keyed: true,
    offline: false,
    pinned: false,
  },
  {
    label: "pinned B moves above A",
    move: "b1",
    direction: "up",
    keyed: true,
    offline: false,
    pinned: true,
  },
  {
    label: "pinned Z moves down past A",
    move: "z1",
    direction: "down",
    keyed: true,
    offline: false,
    pinned: true,
  },
] as const)("group lead ordering: $label", ({ move, direction, keyed, offline, pinned }) => {
  const remote = EnvironmentId.make("offline");
  const group = (id: string) => ({ id, name: id.toUpperCase() });
  const fixture = (id: string, day: number, groupId: string, key: string) => ({
    ...makeThread({
      id: ThreadId.make(id),
      title: id,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" },
      createdAt: `2026-03-${String(day).padStart(2, "0")}T00:00:00.000Z`,
      group: group(groupId),
      ...(pinned && id !== "aL" ? { pinOrderKey: key, pinnedAt: NOW } : {}),
      ...(keyed || id === "aL" ? { activeOrderKey: key, activeOrderAt: NOW } : {}),
    }),
    environmentId: offline && groupId !== "a" ? remote : environmentId,
    ...(id === "aL" ? { groupLeadId: "a" } : {}),
  });
  const threads = [
    fixture("z1", 12, "z", "c"),
    fixture("a1", 3, "a", "g"),
    fixture("a2", 8, "a", "j"),
    fixture("aL", 6, "a", "y"),
    fixture("b1", 1, "b", "p"),
  ];
  const section: "pinned" | "active" = pinned ? "pinned" : "active";
  const display = (shells: typeof threads) =>
    buildThreadListItems({
      threads: shells,
      environmentId: null,
      searchQuery: "",
      now: NOW,
    }).items.map(({ thread }) => thread.id);
  expect(display(threads)).toEqual(["z1", "aL", "a1", "a2", "b1"]);
  const input = {
    ordered: getThreadListOrderedSection({ threads, section, now: NOW }),
    allThreads: threads,
    section,
    reorderableEnvironmentIds: new Set([environmentId]),
  };
  const id = `${environmentId}:${move}`;
  const writes = createThreadMovePlanner(input)(id, direction);
  const changed = move === "z1" ? "a1" : move;
  expect(writes?.map(({ id }) => id)).toEqual([`${environmentId}:${changed}`]);
  const availability = computeThreadMoveAvailability(input).get(id);
  expect(direction === "up" ? availability?.canMoveUp : availability?.canMoveDown).toBe(true);
  const byId = new Map(writes!.map(({ id, orderKey }) => [id, orderKey]));
  const after = threads.map((thread) => {
    const orderKey = byId.get(`${thread.environmentId}:${thread.id}`);
    if (orderKey === undefined) return thread;
    return pinned
      ? { ...thread, pinOrderKey: orderKey }
      : { ...thread, activeOrderKey: orderKey, activeOrderAt: NOW };
  });
  expect(display(after)).toEqual(
    move === "z1"
      ? ["aL", "a1", "a2", "z1", "b1"]
      : move === "b1"
        ? ["z1", "b1", "aL", "a1", "a2"]
        : ["z1", "aL", "a2", "a1", "b1"],
  );
});

describe("moving threads around a fixed group lead", () => {
  const offline = EnvironmentId.make("offline");
  const a = { id: "a", name: "A" };
  const z = { id: "z", name: "Z" };
  const thread = (
    id: string,
    day: number,
    props: Omit<Parameters<typeof makeThread>[0], "id" | "title"> = {},
  ) =>
    makeThread({
      id: ThreadId.make(id),
      title: id,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" },
      createdAt: `2026-03-${String(day).padStart(2, "0")}T00:00:00.000Z`,
      ...props,
    });
  const pin = (pinOrderKey: string | null) => ({ pinnedAt: NOW, pinOrderKey });
  const key = (activeOrderKey: string) => ({ activeOrderKey, activeOrderAt: NOW });
  const oldGroup = [
    thread("aL", 2, { group: a, groupLeadId: a.id }),
    thread("a1", 3, { group: a }),
  ];
  const loose = [thread("P", 12), thread("Q", 10), thread("R", 8)];
  const pinLead = thread("aL", 2, { group: a, groupLeadId: a.id, ...pin("c") });
  const offlineThread = (row: ReturnType<typeof thread>) => ({ ...row, environmentId: offline });
  const drag = (target: string, placement: "before" | "after", env = environmentId) =>
    ({ targetId: `${env}:${target}`, placement }) as const;

  it.each([
    {
      label: "loose P down",
      threads: [...oldGroup, ...loose],
      move: "P",
      direction: "down",
      writes: ["Q"],
      before: "aL a1 P Q R",
      after: "aL a1 Q P R",
    },
    {
      label: "loose Q up",
      threads: [...oldGroup, ...loose],
      move: "Q",
      direction: "up",
      writes: ["Q"],
      before: "aL a1 P Q R",
      after: "aL a1 Q P R",
    },
    {
      label: "loose Q dragged before P",
      threads: [...oldGroup, ...loose],
      move: "Q",
      direction: drag("P", "before"),
      writes: ["Q"],
      before: "aL a1 P Q R",
      after: "aL a1 Q P R",
    },
    {
      label: "loose R dragged before P",
      threads: [...oldGroup, ...loose],
      move: "R",
      direction: drag("P", "before"),
      writes: ["R"],
      before: "aL a1 P Q R",
      after: "aL a1 R P Q",
    },
    {
      label: "loose R dragged after P",
      threads: [...oldGroup, ...loose],
      move: "R",
      direction: drag("P", "after"),
      writes: ["R"],
      before: "aL a1 P Q R",
      after: "aL a1 P R Q",
    },
    {
      label: "loose Q dragged after the last group row",
      threads: [...oldGroup, ...loose],
      move: "Q",
      direction: drag("a1", "after"),
      writes: ["Q"],
      before: "aL a1 P Q R",
      after: "aL a1 Q P R",
    },
    {
      label: "without a lead",
      threads: [...oldGroup.map((row) => ({ ...row, groupLeadId: null })), ...loose],
      move: "P",
      direction: "down",
      writes: ["P"],
      before: "aL a1 P Q R",
      after: "aL a1 Q P R",
    },
    {
      label: "loose P down past offline Q",
      threads: [...oldGroup, loose[0]!, offlineThread(loose[1]!), loose[2]!],
      move: "P",
      direction: "down",
      writes: ["P"],
      before: "aL a1 P Q R",
      after: "aL a1 Q P R",
    },
    {
      label: "member down past offline sibling, lead holds the first key",
      threads: [
        thread("aL", 2, { group: a, groupLeadId: a.id, ...key("c") }),
        thread("a1", 3, { group: a, ...key("g") }),
        offlineThread(thread("a2", 4, { group: a, ...key("m") })),
      ],
      move: "a1",
      direction: "down",
      writes: ["a1"],
      before: "aL a1 a2",
      after: "aL a2 a1",
    },
    {
      label: "pinned P down past a sole pinned lead",
      section: "pinned",
      threads: [
        thread("P", 12, pin("c")),
        thread("aL", 2, { group: a, groupLeadId: a.id, ...pin("g") }),
        thread("a1", 3, { group: a }),
      ],
      move: "P",
      direction: "down",
      writes: ["P"],
      before: "P aL",
      after: "aL P",
    },
    {
      label: "legacy pins without keys",
      section: "pinned",
      threads: [pinLead, thread("P", 12, pin(null)), thread("Q", 10, pin(null))],
      move: "P",
      direction: "down",
      writes: ["Q"],
      before: "aL P Q",
      after: "aL Q P",
    },
    {
      label: "moving a keyless pinned group preserves member order",
      section: "pinned",
      threads: [
        thread("P", 12, pin("r")),
        thread("aL", 1, { group: a, groupLeadId: a.id, ...pin(null) }),
        thread("a2", 2, { group: a, ...pin(null) }),
        thread("a1", 3, { group: a, ...pin(null) }),
      ],
      move: "P",
      direction: "down",
      writes: ["a2"],
      before: "P aL a2 a1",
      after: "aL a2 a1 P",
    },
    {
      label: "tied pins with an offline row",
      section: "pinned",
      threads: [
        pinLead,
        thread("P", 12, pin("n")),
        offlineThread(thread("Q", 10, pin("n"))),
        thread("R", 8, pin("n")),
      ],
      move: "P",
      direction: drag("Q", "after", offline),
      writes: ["P", "R"],
      before: "aL P Q R",
      after: "aL Q P R",
    },
    {
      label: "a keyed pin moves down past a legacy member without changing the group's other rows",
      section: "pinned",
      threads: [
        pinLead,
        thread("z2", 2, { group: z, ...pin("f") }),
        thread("z1", 3, { group: z, ...pin("v") }),
        thread("z0", 4, { group: z, ...pin(null) }),
        thread("P", 12, pin("p")),
      ],
      move: "z1",
      direction: "down",
      writes: ["z0"],
      before: "aL z2 z1 z0 P",
      after: "aL z2 z0 z1 P",
    },
    {
      label: "moving an undated member up preserves the adjacent ordinary member",
      threads: [
        thread("aL", 14, { group: a, groupLeadId: a.id }),
        thread("z0", 3, { group: z, ...key("p") }),
        thread("z1", 4, { group: z }),
        thread("z2", 5, { group: z }),
      ],
      move: "z1",
      direction: "up",
      writes: ["z1", "z0", "z2"],
      before: "aL z0 z1 z2",
      after: "aL z1 z0 z2",
    },
    {
      label: "moving a group into a tie preserves the earlier tied group",
      threads: [
        thread("aL", 2, { group: a, groupLeadId: a.id, ...key("m") }),
        thread("b0", 3, { group: { id: "b", name: "B" }, ...key("y") }),
        thread("z0", 4, { group: z, ...key("m") }),
      ],
      move: "b0",
      direction: "up",
      writes: ["b0", "z0"],
      before: "aL z0 b0",
      after: "aL b0 z0",
    },
    {
      label: "the outgoing holder moves without rewriting an offline sibling",
      threads: [
        thread("a1", 3, { group: a, ...key("g") }),
        offlineThread(thread("a2", 4, { group: a, ...key("m") })),
        thread("aL", 2, { group: a, groupLeadId: a.id, ...key("y") }),
        thread("z0", 5, { group: z, ...key("p") }),
      ],
      move: "a1",
      direction: "down",
      writes: ["a1"],
      before: "aL a1 a2 z0",
      after: "aL a2 a1 z0",
    },
    {
      label: "a sole lead with a legacy pin key can provide its block position",
      section: "pinned",
      threads: [
        thread("P", 12, pin("g")),
        thread("aL", 2, { group: a, groupLeadId: a.id, ...pin(null) }),
      ],
      move: "P",
      direction: "down",
      writes: ["aL"],
      before: "P aL",
      after: "aL P",
    },
    {
      label: "a later member cannot jump an offline first member",
      threads: [
        thread("z1", 1, { group: z, ...key("c") }),
        offlineThread(thread("a1", 2, { group: a, ...key("g") })),
        thread("a2", 3, { group: a, ...key("j") }),
        thread("aL", 4, { group: a, groupLeadId: a.id, ...key("y") }),
      ],
      move: "a2",
      direction: drag("z1", "before"),
      writes: null,
      before: "z1 aL a1 a2",
      after: "z1 aL a1 a2",
    },
  ] as const)("$label", (test) => {
    const section: "pinned" | "active" = test.section ?? "active";
    const threads = [...test.threads];
    const order = (shells: typeof threads) =>
      getThreadListOrderedSection({ threads: shells, section, now: NOW });
    const id = `${environmentId}:${test.move}`;
    const input = {
      ordered: order(threads),
      allThreads: threads,
      section,
      reorderableEnvironmentIds: new Set([environmentId]),
    };
    expect(input.ordered.map((row) => row.id).join(" ")).toBe(test.before);
    const plan = createThreadMovePlanner(input)(id, test.direction);
    if (typeof test.direction === "string") {
      const availability = computeThreadMoveAvailability(input).get(id);
      expect(test.direction === "up" ? availability?.canMoveUp : availability?.canMoveDown).toBe(
        test.writes !== null,
      );
    }
    expect(plan?.map((row) => row.id) ?? null).toEqual(
      test.writes?.map((row) => `${environmentId}:${row}`) ?? null,
    );
    const keys = new Map(plan?.map(({ id, orderKey }) => [id, orderKey]));
    const saved = threads.map((row) => {
      const orderKey = keys.get(`${row.environmentId}:${row.id}`);
      return orderKey === undefined
        ? row
        : { ...row, ...(section === "pinned" ? pin(orderKey) : key(orderKey)) };
    });
    expect(
      order(saved)
        .map((row) => row.id)
        .join(" "),
    ).toBe(test.after);
  });
});

describe.each(["active", "pinned"] as const)("moving directly listed groups in %s", (section) => {
  describe.each(["a0", "q0", "none"] as const)("with group lead %s", (lead) => {
    it.each([
      { move: "b1", direction: "up", changed: "b1", after: "a0 z0 b1 b0 q0" },
      { move: "b0", direction: "up", changed: "b0", after: "a0 b0 b1 z0 q0" },
      { move: "z0", direction: "down", changed: "b0", after: "a0 b0 b1 z0 q0" },
      {
        move: "b0",
        direction: { targetId: `${environmentId}:z0`, placement: "before", section },
        changed: "b0",
        after: "a0 b0 b1 z0 q0",
      },
    ] as const)("$move $direction", ({ move, direction, changed, after }) => {
      const pinned = section === "pinned";
      const parent = { id: "a", name: "A" };
      const writeKey = (orderKey: string) =>
        pinned
          ? { pinnedAt: NOW, pinOrderKey: orderKey }
          : { activeOrderKey: orderKey, activeOrderAt: NOW };
      const threads = (
        [
          ["a0", "a", "e"],
          ["z0", "z", "h"],
          ["b0", "b", "m"],
          ["b1", "b", "w"],
          ["q0", "q", "y"],
        ] as const
      ).map(([id, group, orderKey]) =>
        makeThread({
          id: ThreadId.make(id),
          title: id,
          group: {
            id: group,
            name: group.toUpperCase(),
            ...(group === "z" || group === "b" ? { parents: [parent] } : {}),
          },
          ...(id === lead ? { groupLeadId: group } : {}),
          ...writeKey(orderKey),
        }),
      );
      const inspect = (rows: typeof threads) =>
        getThreadListOrderedSection({ threads: rows, section, now: NOW });
      const input = {
        ordered: inspect(threads),
        allThreads: threads,
        section,
        reorderableEnvironmentIds: new Set([environmentId]),
      };
      expect(input.ordered.map((row) => row.id).join(" ")).toBe("a0 z0 b0 b1 q0");
      const id = `${environmentId}:${move}`;
      const plan = createThreadMovePlanner(input)(id, direction);
      if (typeof direction === "string") {
        const menu = computeThreadMoveAvailability(input).get(id);
        expect(direction === "up" ? menu?.canMoveUp : menu?.canMoveDown).toBe(true);
      }
      expect(plan?.map(({ id }) => id)).toEqual([`${environmentId}:${changed}`]);
      const keys = new Map(plan?.map(({ id, orderKey }) => [id, orderKey]));
      const saved = threads.map((row) => {
        const orderKey = keys.get(`${row.environmentId}:${row.id}`);
        return orderKey === undefined ? row : { ...row, ...writeKey(orderKey) };
      });
      expect(
        inspect(saved)
          .map((row) => row.id)
          .join(" "),
      ).toBe(after);
    });
  });
});

it.each([
  {
    label: "a lead parent stays ahead of its child",
    move: "z0",
    direction: "up",
    expected: "a0 z0 p0 b0",
    writes: [],
  },
  {
    label: "a promoted parent keeps its position when a child moves below a loose pin",
    move: "z0",
    direction: "down",
    expected: "a0 p0 z0 b0",
    writes: ["p0", "z0"],
  },
  {
    label: "moving a sibling block preserves an offline child and a keyless member",
    move: "b0",
    direction: "up",
    expected: "a0 b0 b1 z0 p0",
    writes: ["b0"],
    legacy: true,
  },
] as const)("$label", (test) => {
  const parent = { id: "a", name: "A" };
  const offline = EnvironmentId.make("offline");
  const legacy = "legacy" in test;
  const specs = legacy
    ? ([
        ["a0", "a", "e"],
        ["z0", "z", "h"],
        ["b0", "b", "m"],
        ["b1", "b", null],
        ["p0", null, "y"],
      ] as const)
    : ([
        ["a0", "a", "o"],
        ["z0", "z", "h"],
        ["p0", null, "i"],
        ["b0", "b", "v"],
      ] as const);
  const threads = specs.map(([id, group, pinOrderKey], index) =>
    makeThread({
      id: ThreadId.make(id),
      title: id,
      createdAt: `2026-05-0${index + 1}T00:00:00.000Z`,
      environmentId: legacy && id === "z0" ? offline : environmentId,
      ...(group === null
        ? {}
        : {
            group: {
              id: group,
              name: group.toUpperCase(),
              ...(group === "a" ? {} : { parents: [parent] }),
            },
          }),
      ...(id === "a0" ? { groupLeadId: parent.id } : {}),
      pinnedAt: NOW,
      pinOrderKey,
    }),
  );
  const order = (rows: typeof threads) =>
    getThreadListOrderedSection({ threads: rows, section: "pinned", now: NOW });
  const id = `${environmentId}:${test.move}`;
  const input = {
    ordered: order(threads),
    allThreads: threads,
    section: "pinned" as const,
    reorderableEnvironmentIds: new Set([environmentId]),
  };
  const writes = createThreadMovePlanner(input)(id, test.direction);
  const available = computeThreadMoveAvailability(input).get(id);
  const listed = (rows: typeof threads) => rows.map((row) => row.id).join(" ");
  expect(listed(input.ordered)).toBe(legacy ? "a0 z0 b0 b1 p0" : "a0 z0 p0 b0");
  expect(test.direction === "up" ? available?.canMoveUp : available?.canMoveDown).toBe(
    test.writes.length > 0,
  );
  expect(writes?.map(({ id }) => id) ?? []).toEqual(
    test.writes.map((threadId) => `${environmentId}:${threadId}`),
  );
  const keys = new Map(writes?.map(({ id, orderKey }) => [id, orderKey]));
  const saved = threads.map((row) => {
    const pinOrderKey = keys.get(`${row.environmentId}:${row.id}`);
    return pinOrderKey === undefined ? row : { ...row, pinOrderKey };
  });
  expect(listed(order(saved))).toBe(test.expected);
});

describe("reordering pins alongside a visible group lead that follows its group", () => {
  const parent = { id: "a", name: "A" };
  const offline = EnvironmentId.make("offline");
  const row = (
    name: string,
    pinOrderKey: string | null,
    input: Partial<EnvironmentThreadShell> = {},
  ) =>
    makeThread({
      id: ThreadId.make(name),
      title: name,
      modelSelection: makeRawThreadShell({}).modelSelection,
      pinnedAt: pinOrderKey === null ? null : NOW,
      pinOrderKey,
      ...input,
    });
  const lead = row("a0", null, { group: parent, groupLeadId: parent.id });
  const home = (threads: readonly EnvironmentThreadShell[]) => {
    const { items, groupHeadings } = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });
    const groups = new Set(
      groupHeadings
        ?.filter(({ heading }) => heading.section === "pinned")
        .map(({ heading }) => heading.group.id),
    );
    return items
      .filter(
        (item) =>
          item.pinned ||
          (item.variant === "card" && item.thread.group && groups.has(item.thread.group.id)),
      )
      .map(({ thread }) => thread);
  };
  const ids = (threads: readonly EnvironmentThreadShell[]) => threads.map((thread) => thread.id);
  const key = (id: string) => `${environmentId}:${id}`;
  const arrange = (
    threads: readonly EnvironmentThreadShell[],
    id: string,
    direction: Parameters<ReturnType<typeof createThreadMovePlanner>>[1],
  ) => {
    const section = "pinned";
    const order = getThreadListReorderSection({ threads, section, now: NOW });
    expect(ids(order.pinnedFollowers).sort()).toEqual(
      ids(home(threads).filter((row) => row.pinnedAt == null)).sort(),
    );
    const input = {
      ...order,
      allThreads: threads,
      section,
      reorderableEnvironmentIds: new Set([environmentId]),
    } as const;
    const plan = createThreadMovePlanner(input)(key(id), direction);
    const availability = computeThreadMoveAvailability(input).get(key(id));
    const writes = new Map(plan?.map(({ id, orderKey }) => [id, orderKey]));
    const saved = threads.map((thread) => {
      const pinOrderKey = writes.get(`${thread.environmentId}:${thread.id}`);
      return pinOrderKey === undefined ? thread : { ...thread, pinOrderKey };
    });
    expect(writes.has(key("a0"))).toBe(false);
    return { plan, availability, after: ids(home(saved)) };
  };

  it("uses the first pinned member's key to move the group before a loose pin", () => {
    const threads = [
      row("p0", "c"),
      lead,
      row("a1", "l", { group: parent }),
      row("a2", "y", { group: parent }),
    ];
    expect(ids(home(threads))).toEqual(["p0", "a0", "a1", "a2"]);
    const result = arrange(threads, "a2", { targetId: key("p0"), placement: "before" });
    expect(result.plan?.map(({ id }) => id)).toEqual([key("a1")]);
    expect(result.after).toEqual(["a0", "a1", "a2", "p0"]);
    expect(arrange(threads, "a0", { targetId: key("p0"), placement: "before" }).plan).toBeNull();
  });

  it("keeps another group in place while reordering its own members", () => {
    const group = { id: "b", name: "B" };
    const threads = [
      row("b1", "e", { group }),
      row("b0", "m", { group }),
      row("b2", "o", { group }),
      row("p2", "f", { environmentId: offline }),
      lead,
      row("a1", "j", { group: parent }),
      row("p0", "s"),
      row("p1", "v", { environmentId: offline }),
    ];
    expect(ids(home(threads))).toEqual(["b1", "b0", "b2", "p2", "a0", "a1", "p0", "p1"]);
    const down = arrange(threads, "b0", "down");
    expect(down.availability?.canMoveDown).toBe(true);
    expect(down.plan?.map(({ id }) => id)).toEqual([key("b0")]);
    expect(down.after).toEqual(["b1", "b2", "b0", "p2", "a0", "a1", "p0", "p1"]);
    const drag = arrange(threads, "b1", { targetId: key("b0"), placement: "after" });
    expect(drag.after).toEqual(["b0", "b1", "b2", "p2", "a0", "a1", "p0", "p1"]);
    expect(drag.plan?.map(({ id }) => id).sort()).toEqual([key("b0"), key("b1")]);
  });

  it.each([false, true])("keeps a parent ahead of its child (other visible lead: %s)", (other) => {
    const threads = [
      lead,
      row("a1", "e", { group: parent }),
      row("b0", "h", { group: { id: "b", name: "B", parents: [parent] } }),
      ...(other ? [row("q0", "w", { group: { id: "q", name: "Q" }, groupLeadId: "q" })] : []),
    ];
    const before = ids(home(threads));
    expect(before).toEqual(["a0", "a1", "b0", ...(other ? ["q0"] : [])]);
    const up = arrange(threads, "b0", "up");
    const down = arrange(threads, "a1", "down");
    expect(up.availability?.canMoveUp).toBe(false);
    expect(down.availability?.canMoveDown).toBe(false);
    for (const result of [
      up,
      down,
      arrange(threads, "b0", { targetId: key("a1"), placement: "before" }),
      arrange(threads, "a1", { targetId: key("b0"), placement: "after" }),
    ]) {
      expect(result.plan).toBeNull();
      expect(result.after).toEqual(before);
    }
  });

  it("keeps a parent in place when only its descendants are individually pinned", () => {
    const child = { id: "b", name: "B", parents: [parent] };
    const threads = [
      lead,
      row("b0", "h", { group: child }),
      row("b1", "m", { group: child }),
      row("p0", "v"),
    ];
    expect(ids(home(threads))).toEqual(["a0", "b0", "b1", "p0"]);
    const blocked = arrange(threads, "b0", "up");
    expect(blocked.plan).toBeNull();
    expect(blocked.availability?.canMoveUp).toBe(false);
    const local = arrange(threads, "b1", "up");
    expect(local.availability?.canMoveUp).toBe(true);
    expect(local.plan?.map(({ id }) => id)).toEqual([key("b1")]);
    expect(local.after).toEqual(["a0", "b1", "b0", "p0"]);
  });

  it("moves a keyless child block without writing either offline lead", () => {
    const first = { id: "b", name: "B", parents: [parent] };
    const second = { id: "z", name: "Z", parents: [parent] };
    const threads = [
      { ...lead, environmentId: offline },
      row("b0", "i", { group: first }),
      row("z0", null, { group: second, pinnedAt: NOW }),
      row("z1", null, {
        environmentId: offline,
        group: second,
        groupLeadId: second.id,
        pinnedAt: NOW,
        createdAt: "2026-05-01T00:00:00.000Z",
      }),
    ];
    expect(ids(home(threads))).toEqual(["a0", "b0", "z1", "z0"]);
    for (const direction of ["up", { targetId: key("b0"), placement: "before" }] as const) {
      const result = arrange(threads, "z0", direction);
      if (direction === "up") expect(result.availability?.canMoveUp).toBe(true);
      expect(result.plan?.map(({ id }) => id)).toEqual([key("z0")]);
      expect(result.after).toEqual(["a0", "z1", "z0", "b0"]);
    }
  });

  it.each([
    ["p1", "down", "a0 b0 p1 p0"],
    ["b0", "up", "a0 b0 p1 p0"],
    ["b0", { targetId: key("p1"), placement: "before" }, "a0 b0 p1 p0"],
    ["b0", "down", "p1 p0 a0 b0"],
    ["b0", { targetId: key("p0"), placement: "after" }, "p1 p0 a0 b0"],
    ["p0", "up", "p1 p0 a0 b0"],
    ["p0", { targetId: key("b0"), placement: "before" }, "p1 p0 a0 b0"],
    ["p0", { targetId: key("a0"), placement: "before" }, "p1 p0 a0 b0"],
  ] as const)(
    "moves %s via %j around a parent with no pins of its own",
    (id, direction, expected) => {
      const child = { id: "b", name: "B", parents: [parent] };
      const threads = [
        row("left", "b", { environmentId: offline }),
        row("p1", "d"),
        lead,
        row("b0", "h", { group: child }),
        row("p0", "v"),
        row("right", "x", { environmentId: offline }),
      ];
      expect(ids(home(threads))).toEqual("left p1 a0 b0 p0 right".split(" "));
      const result = arrange(threads, id, direction);
      if (typeof direction === "string") {
        expect(
          direction === "up" ? result.availability?.canMoveUp : result.availability?.canMoveDown,
        ).toBe(true);
      }
      expect(result.plan?.length).toBeGreaterThan(0);
      expect(result.plan?.every(({ id }) => ["p1", "b0", "p0"].map(key).includes(id))).toBe(true);
      expect(result.after).toEqual(`left ${expected} right`.split(" "));
    },
  );

  it.each([
    ["b1", "down"],
    ["p0", "up"],
    ["b0", { targetId: key("p0"), placement: "after" }],
    ["p0", { targetId: key("b0"), placement: "before" }],
  ] as const)(
    "moves %s via %j without changing the order inside the child group",
    (id, direction) => {
      const child = { id: "b", name: "B", parents: [parent] };
      const threads = [
        lead,
        row("b0", "h", { group: child }),
        row("b1", "m", { group: child }),
        row("p0", "v"),
      ];
      expect(ids(home(threads))).toEqual(["a0", "b0", "b1", "p0"]);
      const result = arrange(threads, id, direction);
      if (typeof direction === "string") {
        expect(
          direction === "up" ? result.availability?.canMoveUp : result.availability?.canMoveDown,
        ).toBe(true);
      }
      expect(result.plan?.length).toBeGreaterThan(0);
      expect(result.plan?.every(({ id }) => ["b0", "b1", "p0"].map(key).includes(id))).toBe(true);
      expect(result.after).toEqual(["p0", "a0", "b0", "b1"]);
    },
  );

  it.each([
    ["p1", "down", "a0 b0 p1 z0 p0"],
    ["b0", "up", "a0 b0 p1 z0 p0"],
    ["b0", "down", "p1 a0 z0 b0 p0"],
  ] as const)(
    "moves %s %s among two independently placed child groups",
    (id, direction, expected) => {
      const threads = [
        row("p1", "d"),
        lead,
        row("b0", "h", { group: { id: "b", name: "B", parents: [parent] } }),
        row("z0", "m", { group: { id: "z", name: "Z", parents: [parent] } }),
        row("p0", "v", { environmentId: offline }),
      ];
      expect(ids(home(threads))).toEqual(["p1", "a0", "b0", "z0", "p0"]);
      const result = arrange(threads, id, direction);
      expect(
        direction === "up" ? result.availability?.canMoveUp : result.availability?.canMoveDown,
      ).toBe(true);
      expect(result.plan?.length).toBeGreaterThan(0);
      expect(result.plan?.every(({ id }) => ["p1", "b0", "z0"].map(key).includes(id))).toBe(true);
      expect(result.after).toEqual(expected.split(" "));
    },
  );

  it("rederives multiple parents when the first positioned descendant changes", () => {
    const middle = { id: "m", name: "M", parents: [parent] };
    const threads = [
      row("p0", "c", { environmentId: offline }),
      lead,
      row("m0", null, { environmentId: offline, group: middle, groupLeadId: middle.id }),
      row("b0", "e", { group: { id: "b", name: "B", parents: [parent, middle] } }),
      row("p1", "j"),
      row("z0", "m", { group: { id: "z", name: "Z", parents: [parent, middle] } }),
    ];
    expect(ids(home(threads))).toEqual(["p0", "a0", "m0", "b0", "p1", "z0"]);
    const result = arrange(threads, "z0", { targetId: key("b0"), placement: "before" });
    expect(result.plan?.map(({ id }) => id)).toEqual([key("z0")]);
    expect(result.after).toEqual(["p0", "a0", "m0", "z0", "b0", "p1"]);
  });

  it("preserves a keyless pinned parent's position with an offline child and a display-only descendant", () => {
    const child = { id: "b", name: "B", parents: [parent] };
    const threads = [
      { ...lead, pinnedAt: NOW, createdAt: "2026-05-07T20:50:20.000Z" },
      row("a1", null, {
        group: parent,
        environmentId: offline,
        createdAt: "2026-05-11T12:52:20.000Z",
      }),
      row("b0", null, {
        group: child,
        groupLeadId: child.id,
        pinnedAt: NOW,
        environmentId: offline,
        createdAt: "2026-05-04T23:39:47.000Z",
      }),
      row("z0", null, {
        group: { id: "z", name: "Z", parents: [parent, child] },
        createdAt: "2026-05-12T23:47:25.000Z",
      }),
      row("p0", "l"),
      row("p1", null, { pinnedAt: NOW, createdAt: "2026-05-12T03:50:15.000Z" }),
      row("p2", null, { pinnedAt: NOW, createdAt: "2026-05-12T05:09:18.000Z" }),
    ];
    expect(ids(home(threads))).toEqual(["p0", "a0", "a1", "b0", "z0", "p2", "p1"]);
    const result = arrange(threads, "p2", { targetId: key("p0"), placement: "before" });
    expect(result.plan?.map(({ id }) => id)).toEqual([key("p2")]);
    expect(result.after).toEqual(["p2", "p0", "a0", "a1", "b0", "z0", "p1"]);
  });

  it.each([
    { groupLeadId: null },
    { archivedAt: NOW },
    { settledOverride: "settled" },
    { snoozedAt: NOW, snoozedUntil: "2099-01-01T00:00:00.000Z" },
    { group: { id: "elsewhere", name: "Elsewhere" }, groupLeadId: "elsewhere" },
  ] satisfies Array<Partial<EnvironmentThreadShell>>)(
    "allows child movement when the lead is cleared or outside the pinned display (%j)",
    (override) => {
      const threads = [
        { ...lead, ...override },
        row("a1", "e", { group: parent }),
        row("b0", "h", { group: { id: "b", name: "B", parents: [parent] } }),
      ];
      const result = arrange(threads, "b0", "up");
      expect(result.availability?.canMoveUp).toBe(true);
      expect(result.plan?.map(({ id }) => id)).toEqual([key("b0")]);
      expect(result.after).toEqual(["b0", "a1", ...(override.groupLeadId === null ? ["a0"] : [])]);
    },
  );
});

// Full width pads a card row's content, so its outer style must not pad as well.
describe.each([
  ["ios", iosRows],
  ["android", androidRows],
] as const)("compact card row style on %s", (_, platform) => {
  it("pads the outer style only in the sidebar pane", () => {
    const outer = (sidebarPane: boolean) => {
      const theme = {} as MobileThemeVariables;
      const { cardStyle } = platform.getThreadListRowAppearance(theme, sidebarPane, false);
      return threadRowCardStyle(cardStyle, sidebarPane, 6);
    };
    expect(outer(false)?.paddingVertical).toBeUndefined();
    expect(outer(true)?.paddingVertical).toBe(6);
  });
});

describe("a narrow card's title line", () => {
  it("keeps the head's reserved width without letting it pass the row", () => {
    // Yoga drops the basis of a line's only child that both grows and shrinks.
    expect(threadRowHeadStyle(120)).toMatchObject({
      flexBasis: 120,
      flexGrow: 1,
      flexShrink: 0,
      maxWidth: "100%",
    });
  });

  it("sizes the head by its content when a spacer elsewhere takes the free space", () => {
    expect(threadRowHeadStyle(null)).toEqual({ flexShrink: 1, maxWidth: "100%", minWidth: 0 });
  });
});
