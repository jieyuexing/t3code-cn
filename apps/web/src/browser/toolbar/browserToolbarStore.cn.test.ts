import { assert, describe, it } from "vite-plus/test";

import {
  DEFAULT_BROWSER_TOOLBAR_ORDER,
  moveToolbarItemByDelta,
  normalizeHiddenToolbarItems,
  normalizeToolbarOrder,
  reorderToolbarItems,
} from "./browserToolbarStore.cn";

describe("browserToolbarStore", () => {
  it("preserves custom order, deduplicates entries, and appends any newly added defaults", () => {
    const normalized = normalizeToolbarOrder(["extensions", "ai", "extensions", "unknown-id"]);
    assert.strictEqual(normalized[0], "extensions");
    assert.strictEqual(normalized[1], "ai");
    assert.strictEqual(normalized.length, DEFAULT_BROWSER_TOOLBAR_ORDER.length);
    assert.isFalse(normalized.includes("unknown-id" as never));
  });

  it("filters unknown hidden items and deduplicates", () => {
    assert.deepStrictEqual(normalizeHiddenToolbarItems(["pip", "pip", "bogus", "annotate"]), [
      "pip",
      "annotate",
    ]);
  });

  it("reorders and moves toolbar items safely within bounds", () => {
    const movedUp = moveToolbarItemByDelta(DEFAULT_BROWSER_TOOLBAR_ORDER, "capture", -1);
    assert.strictEqual(movedUp[0], "capture");
    assert.strictEqual(movedUp[1], "annotate");

    const clampedTop = moveToolbarItemByDelta(DEFAULT_BROWSER_TOOLBAR_ORDER, "annotate", -1);
    assert.deepStrictEqual(clampedTop, DEFAULT_BROWSER_TOOLBAR_ORDER);

    const dragged = reorderToolbarItems(DEFAULT_BROWSER_TOOLBAR_ORDER, "extensions", "annotate");
    assert.strictEqual(dragged[0], "extensions");
    assert.strictEqual(dragged[1], "annotate");
  });
});
