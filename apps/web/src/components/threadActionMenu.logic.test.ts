import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts/ipc";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });

  it("includes edit-tags when supported on non-archived threads and disables it without operate scope", () => {
    const enabledItems = buildThreadActionMenuItems({
      ...baseState,
      supports: { ...baseState.supports, tags: true },
    });
    const tagItem = enabledItems.find((item) => item.id === "edit-tags");
    expect(tagItem).toMatchObject({ id: "edit-tags", label: "Tags…", icon: "hash" });
    expect(tagItem?.disabled).toBeUndefined();

    const readonlyItems = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      supports: { ...baseState.supports, tags: true },
    });
    expect(readonlyItems.find((item) => item.id === "edit-tags")?.disabled).toBe(true);

    const archivedItems = buildThreadActionMenuItems({
      ...baseState,
      isArchived: true,
      supports: { ...baseState.supports, tags: true },
    });
    expect(archivedItems.some((item) => item.id === "edit-tags")).toBe(false);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  const research: NonNullable<ThreadActionMenuState["research"]> = [
    { id: "research:attach", label: "Put under a main thread…", icon: "list-tree" },
    {
      id: "research",
      label: "Child threads",
      icon: "list-tree",
      children: [{ id: "research:blank", label: "New blank" }],
    },
  ];

  it("fork: keeps attaching on the first level of both menus and locks it for read-only", () => {
    const sidebar = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      confirmsDelete: false,
      research,
    });
    const at = sidebar.findIndex((item) => item.id === "research:attach");
    expect(sidebar[at]).toEqual({
      id: "research:attach",
      label: "Put under a main thread…",
      disabled: true,
    });
    expect(sidebar[at + 1]?.id).toBe("research");
    const header = buildThreadActionMenuItems({ ...baseState, canOperate: false, research });
    const item = header.find((candidate) => candidate.id === "research:attach");
    expect(item).toMatchObject({ icon: "list-tree", disabled: true });
    expect(header[header.indexOf(item!) + 1]?.id).toBe("research");
  });

  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});
