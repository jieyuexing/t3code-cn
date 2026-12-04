import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionMenuItems, type ThreadActionMenuState } from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isFavorited: false,
  isArchived: false,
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
    favorite: true,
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
        isFavorited: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unfavorite",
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
            "favorite",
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

  it.each([
    ["while the thread is running", { isRunning: true }],
    ["before any run has completed", { hasCompletedRun: false }],
  ])("omits mark unread %s", (_, overrides) => {
    const items = buildThreadActionMenuItems({ ...baseState, ...overrides });
    expect(items.map((item) => item.id)).not.toContain("mark-unread");
  });

  it("disables only rename where no inline title editor exists", () => {
    const items = buildThreadActionMenuItems({ ...baseState, canRename: false });
    expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(["rename"]);
  });

  it("omits favorite actions for archived threads", () => {
    const items = buildThreadActionMenuItems({ ...baseState, isArchived: true });
    expect(items.some((item) => item.id === "favorite" || item.id === "unfavorite")).toBe(false);
  });

  it("includes edit-tags when supported on non-archived threads and disables it without operate scope", () => {
    const enabledItems = buildThreadActionMenuItems({
      ...baseState,
      supports: { ...baseState.supports, tags: true },
    });
    const tagItem = enabledItems.find((item) => item.id === "edit-tags");
    expect(tagItem).toMatchObject({ id: "edit-tags", label: "标签…", icon: "hash" });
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
