import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { mSource, type M } from "gt-i18n";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { editedThreadGroup, groupDraft, threadGroupEdits } from "../threadGroupEditor.ts";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { researchMountLines, researchTagFor } from "./researchThreads.cn.ts";
import { threadGroupEditTargets } from "./threadGroups.ts";
import {
  computeThreadMoveAvailability,
  createPendingThreadOrder,
  createThreadMovePlanner,
  threadArrangementPreviewTops,
} from "./threadOrder.ts";
import { sortActiveThreadsByOrderKey } from "./threadSort.ts";
// Import through the same entry as the apps so threadList.ts initializes before threadListLayout.ts.
import {
  buildThreadListItems,
  buildThreadListRowItems,
  changeThreadSwipe,
  DEFAULT_THREAD_SWIPES,
  getThreadListOrderedSection,
  getThreadListReorderSection,
  partitionThreadList,
  resolveThreadGroupHeadingAction,
  resolveThreadSwipeButtons,
  threadArrangementMounts,
  threadArrangementSections,
  threadGroupHeadingPermissions,
  threadGroupHeadingsEqual,
  threadListRowsAreEqual,
  threadTitleActions,
  type ThreadListItem,
} from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

it("offers the matching pin action in the title menu only for eligible threads", () => {
  const thread = active!;
  expect(threadTitleActions(thread, NOW)?.pin).toBe("pinThread");
  expect(threadTitleActions({ ...thread, pinnedAt: NOW }, NOW)?.pin).toBe("unpinThread");
  expect(threadTitleActions({ ...thread, archivedAt: NOW }, NOW)).toBeNull();
});

it("keeps flat project-folder rows in send order when threads share a hidden group", () => {
  const group = { id: "group-a", name: "Alpha" };
  const at = (minute: number) => `2026-06-01T00:0${minute}:00.000Z`;
  const thread = (id: string, sentAt: string, inGroup: boolean) => ({
    ...active!,
    id: ThreadId.make(id),
    createdAt: at(0),
    latestUserAuthoredMessageAt: sentAt,
    group: inGroup ? group : null,
  });
  const { activeThreads } = partitionThreadList({
    threads: [
      thread("older-grouped", at(1), true),
      thread("latest", at(3), false),
      thread("middle-grouped", at(2), true),
    ],
    now: NOW,
    sortActiveBySend: true,
    isWorking: () => false,
  });
  expect(activeThreads.map((row) => row.id)).toEqual(["latest", "middle-grouped", "older-grouped"]);
});

it("swaps Snooze into full swipe without promoting the second button when snooze is gated", () => {
  const swipes = changeThreadSwipe(DEFAULT_THREAD_SWIPES, "full", "snooze");
  expect(swipes).toEqual({ full: "snooze", secondary: "settle" });
  const defaults = { primary: "settle", secondary: "snooze" } as const;
  expect(resolveThreadSwipeButtons(defaults, swipes, active!, true, true)).toEqual({
    primary: "snooze",
    secondary: "settle",
  });
  const copy = changeThreadSwipe(swipes, "secondary", "copy-thread");
  const gated = { primary: "settle", secondary: null } as const;
  expect(resolveThreadSwipeButtons(gated, copy, active!, true, true)).toEqual({
    primary: null,
    secondary: "copy-thread",
  });
  expect(resolveThreadSwipeButtons(gated, copy, active!, false, true)).toEqual({
    primary: null,
    secondary: null,
  });
  const wake = { primary: "unsnooze", secondary: null } as const;
  expect(resolveThreadSwipeButtons(wake, swipes, active!, true, true)).toEqual(wake);
});

describe("buildThreadListItems", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === working!.id,
      workingShelfExpanded: true,
      settledShelfExpanded: false,
      selectedThreadKey: `${settledOpen!.environmentId}:${settledOpen!.id}`,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      [pinned!.id, "card", true],
      [active!.id, "card", false],
      [working!.id, "card", false],
      [settledOpen!.id, "slim", false],
    ]);
    expect(layout).toMatchObject({
      workingCount: 1,
      workingShelfHeaderIndex: 2,
      snoozedShelfHeaderIndex: null,
      settledCount: 2,
      settledShelfHeaderIndex: 3,
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "list-thread" ? row.item.thread.id : row.type))).toEqual(
      [
        pinned!.id,
        active!.id,
        "list-working-shelf",
        working!.id,
        "list-settled-shelf",
        settledOpen!.id,
      ],
    );
  });

  it("lays out collapsible group headings and shares snooze wake labels", () => {
    const groupA = { id: "group-a", name: "Alpha" };
    const icon = { kind: "lucide", name: "bug", color: "red" } as const;
    const groupB = { id: "group-b", name: "Beta" };
    const wakeAt = "2026-06-03T09:00:00.000Z";
    const threads = [
      {
        ...settledOther!,
        id: ThreadId.make("archived"),
        archivedAt: NOW,
        group: { ...groupA, icon: { ...icon, name: "star" } },
      },
      {
        ...settledOther!,
        id: ThreadId.make("hidden"),
        environmentId: EnvironmentId.make("hidden"),
        group: { ...groupA, icon },
      },
      { ...active!, group: groupA, pullRequests: working!.pullRequests },
      {
        ...working!,
        group: groupA,
        pullRequests: [...working!.pullRequests, ...pinned!.pullRequests],
      },
      { ...pinned!, pinnedAt: null, group: null },
      {
        ...settledOther!,
        id: settledOpen!.id,
        snoozedUntil: wakeAt,
        group: groupB,
      },
      {
        ...settledOther!,
        snoozedUntil: wakeAt,
        group: groupB,
      },
    ];
    const selectedKey = `${settledOpen!.environmentId}:${settledOpen!.id}`;
    const layout = buildThreadListItems({
      threads,
      environmentId: active!.environmentId,
      searchQuery: "",
      now: NOW,
      snoozedShelfExpanded: true,
      selectedThreadKey: selectedKey,
      toggledGroupKeys: new Set([groupA.id]),
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      snoozedShelfExpanded: true,
      snoozeLabelNow: NOW,
    });

    const heading = layout.groupHeadings![0]!.heading;

    expect(heading.group.icon).toEqual(icon);
    expect(threadGroupEditTargets(threads, groupA.id).map((thread) => thread.id)).toEqual([
      "hidden",
      active!.id,
      working!.id,
    ]);
    const draft = groupDraft(groupA, threads);
    expect(editedThreadGroup({ ...draft, name: "Renamed" })?.icon).toEqual(icon);
    expect(editedThreadGroup({ ...draft, iconName: undefined })).toEqual(groupA);
    const live = { ...groupA, name: "Remote", icon: { ...icon, name: "star" } };
    const members = [{ ...active!, group: live }];
    expect(threadGroupEdits({ ...draft, name: "Local" }, members)[0]?.group).toEqual({
      ...live,
      name: "Local",
    });
    expect(threadGroupEdits({ ...draft, iconName: undefined }, members)[0]?.group).toEqual({
      id: groupA.id,
      name: live.name,
    });
    expect(threadGroupHeadingsEqual(heading, { ...heading, group: groupA })).toBe(false);
    expect(rows[0]).toMatchObject({ heading: { pullRequestCount: 2 } });
    // Active groupA is toggled collapsed (no selected thread -> 0 rows under its heading).
    // Snoozed groupB starts collapsed, keeping only the selected thread with groupEnd/groupActive.
    expect(
      rows.map((row) =>
        row.type === "list-group"
          ? `group:${row.heading.section}:${row.heading.group.id}:${row.heading.collapsed}:${row.sharedWakeLabelText !== undefined}`
          : row.type === "list-thread"
            ? `${row.item.thread.id}:end=${row.item.groupEnd === true}:active=${row.item.groupActive === true}:wake=${row.snoozeWakeLabelText !== undefined}:div=${row.showTrailingDivider}`
            : row.type,
      ),
    ).toEqual([
      "group:active:group-a:true:false",
      `${pinned!.id}:end=false:active=false:wake=false:div=false`,
      "list-snoozed-shelf",
      "group:snoozed:group-b:true:true",
      `${settledOpen!.id}:end=true:active=true:wake=false:div=false`,
    ]);
  });

  it("sorts pinned and active threads once per shell update for move order and layout", () => {
    const at = (minute: number) => `2026-06-01T${String(minute).padStart(2, "0")}:00:00.000Z`;
    // Only the section sorts read order keys here, so key reads count sort passes.
    const keyReads = { pinned: 0, active: 0 };
    const threads = Array.from({ length: 12 }, (_, index) =>
      Object.defineProperties(
        {
          ...active!,
          id: ThreadId.make(`thread-${index}`),
          createdAt: at(index),
          updatedAt: at(index),
          pinnedAt: index < 4 ? at(index) : null,
          settledOverride: index >= 9 ? ("settled" as const) : null,
        },
        {
          pinOrderKey: { get: () => (keyReads.pinned++, null) },
          activeOrderKey: { get: () => (keyReads.active++, null) },
        },
      ),
    );
    const shellUpdate = (input: typeof threads) => {
      keyReads.pinned = 0;
      keyReads.active = 0;
      const order = [
        ...getThreadListOrderedSection({ threads: input, section: "pinned", now: NOW }),
        ...getThreadListOrderedSection({ threads: input, section: "active", now: NOW }),
      ];
      const layout = buildThreadListItems({
        threads: input,
        environmentId: null,
        searchQuery: "",
        now: NOW,
      });
      return { order, layout, reads: { ...keyReads } };
    };
    shellUpdate(threads);
    const updated = threads.map((thread) =>
      thread.id === "thread-6" ? { ...thread, title: "Renamed" } : thread,
    );
    const { order, layout, reads } = shellUpdate(updated);
    keyReads.active = 0;
    sortActiveThreadsByOrderKey(updated.slice(4, 9), undefined, updated);
    expect(
      [reads.pinned, reads.active],
      "order key reads by pinned and active sorts for one shell update",
    ).toEqual([0, keyReads.active]);
    expect(layout.items.slice(0, order.length).map((item) => item.thread)).toEqual(order);
  });
});

it("runs a group heading's Pin and Snooze on the group's current threads", () => {
  const group = { id: "group-a", name: "Alpha" };
  const pinnedAt = "2026-06-01T00:00:00.000Z";
  const threads = [
    { ...pinned!, pinnedAt, group },
    { ...active!, group },
    // Pinned on a machine the list filters out: it would keep the group in Pinned.
    { ...settledOther!, environmentId: EnvironmentId.make("hidden"), pinnedAt, group },
  ];
  const headingIn = (environmentId: EnvironmentId | null, list = threads) =>
    buildThreadListItems({ threads: list, environmentId, searchQuery: "", now: NOW })
      .groupHeadings![0]!.heading;
  const ids = (plan: ReturnType<typeof resolveThreadGroupHeadingAction>) =>
    "threads" in plan ? [plan.kind, plan.threads.map((thread) => thread.id)] : [plan.kind];

  const pinnedHeading = headingIn(active!.environmentId);
  expect(pinnedHeading.section).toBe("pinned");
  expect(
    ids(
      resolveThreadGroupHeadingAction({ heading: pinnedHeading, action: "pin", threads, now: NOW }),
    ),
  ).toEqual(["unpin", [pinned!.id, settledOther!.id]]);

  const unpinned = threads.slice(0, 2).map((thread) => ({ ...thread, pinnedAt: null }));
  const activeHeading = headingIn(null, unpinned);
  expect(
    ids(
      resolveThreadGroupHeadingAction({
        heading: activeHeading,
        action: "pin",
        threads: unpinned,
        now: NOW,
      }),
    ),
  ).toEqual(["pin", activeHeading.threadKeys.map((key) => key.split(":")[1])]);
  // A thread that left the group since the heading rendered is not changed.
  expect(
    ids(
      resolveThreadGroupHeadingAction({
        heading: activeHeading,
        action: "settle",
        threads: [unpinned[0]!, { ...unpinned[1]!, group: null }],
        now: NOW,
      }),
    ),
  ).toEqual(["settle", [unpinned[0]!.id]]);
  expect(
    resolveThreadGroupHeadingAction({
      heading: activeHeading,
      action: "snooze",
      threads: [unpinned[0]!, { ...unpinned[1]!, hasPendingApprovals: true }],
      now: NOW,
    }),
  ).toMatchObject({ kind: "cannot-snooze", thread: { id: active!.id } });
  expect(
    resolveThreadGroupHeadingAction({
      heading: activeHeading,
      action: "snooze",
      threads: [unpinned[0]!, { ...unpinned[1]!, pendingGuestMessageCount: 1 }],
      now: NOW,
    }),
  ).toMatchObject({
    kind: "cannot-snooze",
    reason: "A guest sent this thread a message. Review it before snoozing the thread.",
  });
});

it("reads one path per subgroup and unpins only a heading's own threads", () => {
  const outer = { id: "outer", name: "Outer" };
  const inner = { id: "inner", name: "Inner", placedAt: 1, parents: [outer] };
  const pinnedAt = "2026-06-01T00:00:00.000Z";
  const threads = [
    { ...active!, group: outer },
    { ...pinned!, pinnedAt, group: inner },
    // Saved before the subgroup moved into Outer.
    { ...settledOpen!, settledOverride: "settled" as const, group: { id: "inner", name: "Inner" } },
  ];
  const headings = buildThreadListItems({
    threads,
    environmentId: null,
    searchQuery: "",
    now: NOW,
  }).groupHeadings!.map((entry) => entry.heading);
  const every = new Set([active!.environmentId]);
  expect(
    headings.map((heading) => [
      heading.section,
      [...(heading.group.parents ?? []), heading.group].map((entry) => entry.name).join(" / "),
      threadGroupHeadingPermissions({
        heading,
        canOperate: () => true,
        canTriage: () => true,
        pinningEnvironmentIds: every,
        settlementEnvironmentIds: every,
        snoozeEnvironmentIds: every,
      }).canPin,
    ]),
  ).toEqual([
    ["pinned", "Outer / Inner", true],
    ["pinned", "Outer", false],
    ["settled", "Outer / Inner", true],
  ]);
  const plan = resolveThreadGroupHeadingAction({
    heading: headings.find((heading) => heading.group.id === "outer")!,
    action: "pin",
    threads,
    now: NOW,
  });
  expect(plan).toMatchObject({ kind: "unpin", threads: [] });
});

it("marks every heading whose path was cut because two groups were moved into each other", () => {
  const outer = { id: "outer", name: "Outer", placedAt: 5 };
  const inner = { id: "inner", name: "Inner", placedAt: 5 };
  const headings = buildThreadListItems({
    threads: [
      { ...active!, group: { ...outer, parents: [{ id: "inner", name: "Inner" }] } },
      { ...pinned!, group: { ...inner, parents: [{ id: "outer", name: "Outer" }] } },
      { ...settledOpen!, group: { id: "plain", name: "Plain" } },
    ],
    environmentId: null,
    searchQuery: "",
    now: NOW,
  }).groupHeadings!.map(({ heading }) => [heading.group.id, heading.nestingConflict === true]);
  expect(Object.fromEntries(headings)).toEqual({ outer: true, inner: true, plain: false });
});

it("pins by the newest placement, also when only a settled thread holds it", () => {
  const outer = { id: "outer", name: "Outer" };
  const inner = { id: "inner", name: "Inner" };
  const threads = [
    { ...active!, group: outer },
    // An offline machine still has Inner at the top level.
    { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z", group: inner },
    {
      ...settledOpen!,
      settledOverride: "settled" as const,
      group: { ...inner, placedAt: 1, parents: [outer] },
    },
  ];
  const headings = buildThreadListItems({
    threads,
    environmentId: null,
    searchQuery: "",
    now: NOW,
  }).groupHeadings!.map(({ heading }) => [heading.section, heading.group.id]);
  expect(headings).toEqual([
    ["pinned", "inner"],
    ["pinned", "outer"],
    ["settled", "inner"],
  ]);
  const ordered = (section: "pinned" | "active") =>
    getThreadListOrderedSection({ threads, section, now: NOW }).map(({ id }) => id);
  expect(ordered("active")).not.toContain(active!.id);
});

describe("buildThreadListRowItems time labels", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the clock and the shell's status on every build", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const ago = (clock: string) => `2026-06-01T${clock}:00.000Z`;
    const thread = {
      ...settledOther!,
      latestRun: null,
      runtime: null,
      settledAt: ago("22:30"),
      latestUserMessageAt: null,
      updatedAt: ago("23:55"),
    };
    const row = (
      shell: ThreadListItem["thread"],
      extra: Partial<ThreadListItem> = {},
    ): ThreadListItem => ({
      thread: shell,
      variant: "card",
      snoozed: false,
      pinned: false,
      wokeAt: null,
      isLast: false,
      ...extra,
    });
    const labels = (items: ReadonlyArray<ThreadListItem>, resolve: M = mSource) =>
      buildThreadListRowItems({ items, pendingTasks: [], resolve }).map((entry) =>
        entry.type === "list-thread" ? entry.timeLabel : entry.type,
      );

    expect(
      labels([
        row(thread),
        row(thread, { variant: "slim" }),
        row(thread, { variant: "slim", snoozed: true }),
        row(thread, { wokeAt: ago("23:59") }),
        row({ ...thread, updatedAt: "", createdAt: "bad" }),
      ]),
    ).toEqual(["5m", "1h", "5m", "", ""]);

    vi.setSystemTime(Date.parse(NOW) + 60_000);
    expect(labels([row(thread)])).toEqual(["6m"]);
    expect(labels([row(thread)], ((message) => `x${mSource(message)}`) as M)).toEqual(["x6m"]);
    expect(labels([row({ ...thread, hasPendingApprovals: true })])).toEqual([""]);
  });

  const tickRows = (minute: number, threads: ReadonlyArray<ThreadListItem["thread"]>) => {
    const now = `2026-06-02T00:${String(minute).padStart(2, "0")}:00.000Z`;
    vi.setSystemTime(Date.parse(now));
    const items = threads.map((thread): ThreadListItem => ({
      thread,
      variant: thread.settledAt === null ? "card" : "slim",
      snoozed: thread.snoozedUntil != null,
      pinned: false,
      wokeAt: null,
      isLast: false,
    }));
    return buildThreadListRowItems({
      items,
      pendingTasks: [],
      snoozeLabelNow: now,
    });
  };
  const invalidatedRows = (
    before: ReturnType<typeof tickRows>,
    after: ReturnType<typeof tickRows>,
  ) => after.filter((row, index) => !threadListRowsAreEqual(before[index]!, row)).length;

  it("keeps snoozable rows with unchanged labels equal across minute ticks", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const hoursAgo = (hours: number) =>
      `2026-06-01T${String(24 - hours).padStart(2, "0")}:00:00.000Z`;
    const quiet = { ...settledOther!, latestRun: null, runtime: null, latestUserMessageAt: null };
    const threads = Array.from({ length: 6 }, (_, index) => ({
      ...quiet,
      id: ThreadId.make(`quiet-${index}`),
      updatedAt: hoursAgo(2 + index),
      settledAt: index % 2 === 0 ? null : hoursAgo(3 + index),
    }));
    let previous = tickRows(0, threads);
    let invalidated = 0;
    for (let minute = 1; minute <= 10; minute += 1) {
      const next = tickRows(minute, threads);
      invalidated += invalidatedRows(previous, next);
      previous = next;
    }
    expect(invalidated, "rows invalidated by minute ticks with unchanged labels").toBe(0);
  });

  it("still invalidates rows whose time or wake label changes on a minute tick", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const quiet = { ...settledOther!, latestRun: null, runtime: null, latestUserMessageAt: null };
    const threads = [
      {
        ...quiet,
        id: ThreadId.make("recent"),
        settledAt: null,
        updatedAt: "2026-06-01T23:55:00.000Z",
      },
      {
        ...quiet,
        id: ThreadId.make("waking"),
        settledAt: null,
        updatedAt: "2026-06-01T20:00:00.000Z",
        snoozedUntil: "2026-06-02T00:05:00.000Z",
      },
    ];
    const before = tickRows(0, threads);
    const after = tickRows(1, threads);
    expect(
      after.map((row) =>
        row.type === "list-thread" ? [row.timeLabel, row.snoozeWakeLabelText] : [],
      ),
    ).toEqual([
      ["6m", undefined],
      ["", "4m"],
    ]);
    expect(
      before.map((row) => (row.type === "list-thread" ? row.snoozeWakeLabelText : "")),
    ).toEqual([undefined, "5m"]);
    expect(invalidatedRows(before, after)).toBe(2);
  });
});

describe("manual mount lines", () => {
  const groupA = { id: "group-a", name: "Alpha" };
  const groupB = { id: "group-b", name: "Beta" };
  const thread = (
    id: string,
    orderKey: string,
    group: { id: string; name: string } | null,
    main?: string,
  ): EnvironmentThreadShell => ({
    ...active!,
    id: ThreadId.make(id),
    title: id,
    activeOrderKey: orderKey,
    group,
    source: {
      ...active!.source,
      tags: main === undefined ? [] : [researchTagFor(ThreadId.make(main))],
    },
  });
  const listRows = (
    threads: EnvironmentThreadShell[],
    searchQuery = "",
    researchHiddenKeys?: ReadonlySet<string>,
  ) => {
    const layout = buildThreadListItems({
      researchHiddenKeys,
      threads,
      environmentId: null,
      searchQuery,
      now: NOW,
      workingShelfEnabled: false,
      snoozedShelfExpanded: false,
      settledShelfExpanded: false,
    });
    return buildThreadListRowItems({
      items: layout.items,
      pendingTasks: [],
      groupHeadings: layout.groupHeadings,
    }).flatMap((row) => (row.type === "list-thread" ? [row] : []));
  };
  const hints = (row: ReturnType<typeof listRows>[number]) => [
    row.item.thread.id,
    row.item.mountedUnder?.title,
    row.mountLine,
  ];
  const rows = (...args: Parameters<typeof listRows>) => listRows(...args).map(hints);

  it("keeps visible siblings under their main without crossing groups", () => {
    expect(
      rows([
        thread("main", "a", groupA),
        thread("first", "b", groupA, "main"),
        thread("second", "c", groupA, "main"),
        thread("plain", "d", groupA),
        thread("apart", "e", groupA, "main"),
        thread("elsewhere", "f", groupB, "main"),
        thread("loose-main", "g", null),
        thread("loose-child", "h", null, "loose-main"),
      ]),
    ).toEqual([
      ["main", undefined, "start"],
      ["first", "main", "through"],
      ["second", "main", "through"],
      ["apart", "main", "end"],
      ["plain", undefined, undefined],
      ["elsewhere", "main", undefined],
      ["loose-main", undefined, undefined],
      ["loose-child", "loose-main", undefined],
    ]);
  });

  it("never connects across groups, even with no heading between the rows", () => {
    const main = thread("main", "a", groupA);
    const child = thread("child", "b", groupB, "main");
    expect(researchMountLines([{ thread: main }, { thread: child, mountedUnder: main }]).size).toBe(
      0,
    );
  });

  it("never connects a child listed from another environment", () => {
    const main = thread("main", "a", groupA);
    const child = {
      ...thread("child", "b", groupA, "main"),
      environmentId: EnvironmentId.make("environment-2"),
    };
    expect(researchMountLines([{ thread: main }, { thread: child, mountedUnder: main }]).size).toBe(
      0,
    );
  });

  it("never connects across visible sections, but keeps a pinned group's followers together", () => {
    const main = thread("main", "a", groupA);
    const child = thread("child", "b", groupA, "main");
    expect(
      researchMountLines([
        { thread: main, section: "pinned" },
        { thread: child, mountedUnder: main, section: "active" },
      ]).size,
    ).toBe(0);

    // Another member's pin brings the whole group up; neither of these has a pin of its own.
    // Followers with equal times list by id.
    const lead = thread("lead", "a", groupA);
    const side = thread("side", "b", groupA, "lead");
    const pinned = { ...thread("zz-pinned", "c", groupA), pinnedAt: main.createdAt };
    expect(rows([lead, side, pinned]).filter(([, , line]) => line !== undefined)).toEqual([
      ["lead", undefined, "start"],
      ["side", "lead", "end"],
    ]);
    // Settling the child lists it in another section, under that section's own heading.
    const settled = { ...child, settledAt: child.createdAt, settledOverride: "settled" as const };
    expect(rows([main, settled]).filter(([, , line]) => line !== undefined)).toEqual([]);
  });

  it("drops every hint of a mount while either end is hidden, and brings it back", () => {
    const threads = [
      thread("main", "a", groupA),
      thread("first", "b", groupA, "main"),
      thread("second", "c", groupA, "main"),
    ];
    const hide = (id: string) =>
      new Set([
        threadKey({ environmentId: threads[0]!.environmentId, threadId: ThreadId.make(id) }),
      ]);
    const shown = listRows(threads);

    // Hidden rows stay listed: the caller decides what the list holds, not this set.
    expect(rows(threads, "", hide("main"))).toEqual([
      ["main", undefined, undefined],
      ["first", undefined, undefined],
      ["second", undefined, undefined],
    ]);
    expect(rows(threads, "d", hide("main")).filter(([, under]) => under !== undefined)).toEqual([]);
    // Only the visible sibling moves. A hidden row never supplies a link or a title.
    expect(rows(threads, "", hide("first"))).toEqual([
      ["main", undefined, "start"],
      ["second", "main", "end"],
      ["first", undefined, undefined],
    ]);
    expect(rows(threads, "second", hide("second"))).toEqual([["second", undefined, undefined]]);

    // Recycled rows must redraw both ways.
    const concealed = listRows(threads, "", hide("main"));
    for (const [index, row] of shown.entries()) {
      expect(threadListRowsAreEqual(row, concealed[index]!), row.item.thread.id).toBe(false);
    }
    const restored = listRows(threads, "", new Set());
    expect(restored.map(hints)).toEqual(shown.map(hints));
    for (const [index, row] of shown.entries()) {
      expect(threadListRowsAreEqual(row, restored[index]!), row.item.thread.id).toBe(true);
    }
  });

  it("moves a mount as one block and reloads in the order the move held", () => {
    // The first child has the group's earliest key, so it holds the group's place.
    const threads = [
      thread("early", "b", groupA, "main"),
      thread("plain", "d", groupA),
      thread("main", "f", groupA),
      thread("late", "h", groupA, "main"),
      thread("other", "c", groupB),
    ];
    const key = (id: string) => `${active!.environmentId}:${id}`;
    const section = (
      rows: EnvironmentThreadShell[],
      pendingOrder: ReturnType<typeof createPendingThreadOrder> | null = null,
    ) => getThreadListReorderSection({ threads: rows, section: "active", now: NOW, pendingOrder });
    const ids = (rows: readonly EnvironmentThreadShell[]) => rows.map(({ id }) => id);
    const listed = section(threads);
    const input = {
      ...listed,
      allThreads: threads,
      section: "active" as const,
      reorderableEnvironmentIds: new Set([active!.environmentId]),
    };
    expect(ids(listed.ordered)).toEqual(["plain", "main", "early", "late", "other"]);

    const plan = createThreadMovePlanner(input);
    const onto = (id: string, placement: "before" | "after") => ({ targetId: key(id), placement });
    for (const out of [onto("plain", "before"), onto("main", "before"), onto("other", "after")]) {
      expect(plan(key("early"), out)).toBeNull();
    }
    expect(computeThreadMoveAvailability(input).get(key("early"))).toEqual({
      canMoveUp: false,
      canMoveDown: true,
    });
    for (const [id, direction, expected] of [
      ["main", "up", ["main", "early", "late", "plain", "other"]],
      ["plain", onto("early", "before"), ["main", "early", "late", "plain", "other"]],
      ["early", "down", ["plain", "main", "late", "early", "other"]],
      ["other", "up", ["other", "plain", "main", "early", "late"]],
    ] as const) {
      const assignments = plan(key(id), direction)!;
      const held = createPendingThreadOrder({
        ...input,
        movedId: key(id),
        direction,
        assignments,
        occurredAt: NOW,
      });
      const saved = new Map(assignments.map((row) => [row.id, row.orderKey]));
      const reloaded = threads.map((row) => ({
        ...row,
        activeOrderKey: saved.get(key(row.id)) ?? row.activeOrderKey,
      }));
      expect(ids(section(threads, held).ordered), id).toEqual(expected);
      expect(ids(section(reloaded).ordered), id).toEqual(expected);
    }
  });

  it("arranges a pinned main thread with its unpinned child, and links no hidden thread", () => {
    const pin = (row: EnvironmentThreadShell, pinOrderKey: string) => ({
      ...row,
      pinOrderKey,
      pinnedAt: row.createdAt,
    });
    const threads = [
      pin(thread("main", "a", groupA), "b"),
      pin(thread("peer", "b", groupA), "d"),
      thread("child", "c", groupA, "main"),
    ];
    const arrange = (researchHiddenKeys?: ReadonlySet<string>) => {
      const sections = threadArrangementSections({
        threads,
        now: NOW,
        researchHiddenKeys,
        workingShelfEnabled: false,
        boringSidebarEnabled: false,
      });
      return { sections, mounts: threadArrangementMounts(sections, []) };
    };
    const ids = (rows: readonly EnvironmentThreadShell[]) => rows.map(({ id }) => id);
    const { sections, mounts } = arrange();
    expect(ids(mounts.pinned)).toEqual(["main", "child", "peer"]);

    const key = (id: string) => `${active!.environmentId}:${id}`;
    const writes = createThreadMovePlanner({
      ordered: sections.arrangeablePinned,
      pinnedFollowers: sections.followers,
      mountedTo: mounts.parents,
      allThreads: threads,
      section: "pinned",
      reorderableEnvironmentIds: new Set([active!.environmentId]),
    })(key("main"), "down")!;
    expect(writes.map(({ id }) => id)).not.toContain(key("child"));
    const tops = threadArrangementPreviewTops({
      sections,
      threads,
      source: threads[0]!,
      section: "pinned",
      keys: new Map(writes.map((row) => [row.id, row.orderKey])),
      now: NOW,
      boringSidebarEnabled: false,
      workingShelfEnabled: false,
      returnedAt: () => undefined,
      headerHeight: 0,
      rowHeight: 1,
    })!;
    expect(["peer", "main", "child"].map((id) => tops.get(key(id)))).toEqual([0, 1, 2]);

    const hidden = arrange(
      new Set([
        threadKey({
          environmentId: active!.environmentId,
          threadId: ThreadId.make("child"),
        }),
      ]),
    ).mounts;
    expect(ids(hidden.pinned)).toEqual(["main", "peer", "child"]);
    expect(hidden.linked.size).toBe(0);
  });

  it("draws nothing for a missing main thread, another environment or a flat search", () => {
    const main = thread("main", "a", groupA);
    const child = thread("child", "b", groupA, "main");
    expect(rows([child])).toEqual([["child", undefined, undefined]]);
    expect(rows([main, { ...child, environmentId: EnvironmentId.make("environment-2") }])).toEqual([
      ["main", undefined, undefined],
      ["child", undefined, undefined],
    ]);
    const found = rows(
      [main, child].map((entry) => ({ ...entry, title: `shared ${entry.title}` })),
      "shared",
    );
    // The child keeps its identity in search results, which have no group inset to draw in.
    expect(found).toHaveLength(2);
    expect(found.filter(([, under]) => under !== undefined)).toHaveLength(1);
    expect(found.filter(([, , line]) => line !== undefined)).toHaveLength(0);
  });
});
