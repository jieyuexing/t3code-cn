import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { surfaceShortcutActionForKey } from "./RightPanelTabs";
import { resolveThreadSurfaceTitle } from "./chat/sideThreadDisplay.cn";

function shortcutEvent(
  key: string,
  overrides: Partial<Parameters<typeof surfaceShortcutActionForKey>[1]> = {},
): Parameters<typeof surfaceShortcutActionForKey>[1] {
  return {
    key,
    altKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    isComposing: false,
    metaKey: false,
    ...overrides,
  };
}

describe("surface shortcuts", () => {
  const actions = [
    { shortcut: "B", available: true, label: "Browser" },
    { shortcut: "D", available: false, label: "Diff" },
    { shortcut: "T", available: true, label: "Terminal" },
    { shortcut: "M", available: true, label: "Device" },
  ] as const;

  it("falls back to the physical key when the layout types a non-Latin letter or mark", () => {
    // Ukrainian layout: the B key types "и".
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u0438", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Greek layout: the B key types "β".
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u03b2", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Thai layout: the B key types the vowel sign "\u0e34", a combining mark.
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u0e34", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Arabic (101) layout: the B key types lam alef "\u0644\u0627", two code points.
    expect(
      surfaceShortcutActionForKey(actions, shortcutEvent("\u0644\u0627", { code: "KeyB" })),
    ).toBe(actions[0]);
    // Ukrainian layout: the D key types "\u0432", but the Diff surface is unavailable.
    expect(
      surfaceShortcutActionForKey(actions, shortcutEvent("\u0432", { code: "KeyD" })),
    ).toBeNull();
  });
});

describe("resolveThreadSurfaceTitle", () => {
  const rootThreadId = ThreadId.make("root");

  it("keeps the original title for normal top-level threads and side chats, and formats subagents", () => {
    expect(resolveThreadSurfaceTitle(null, "Thread")).toBe("Thread");

    expect(
      resolveThreadSurfaceTitle(
        {
          title: "Subagent: Keep full top-level title",
          lineage: {
            rootThreadId,
            parentThreadId: null,
            relationshipToParent: null,
          },
        },
        "Thread",
      ),
    ).toBe("Subagent: Keep full top-level title");

    expect(
      resolveThreadSurfaceTitle(
        {
          title: "Subagent: Side chat title",
          lineage: {
            rootThreadId,
            parentThreadId: rootThreadId,
            relationshipToParent: "fork",
            sideChat: true,
          },
        },
        "Thread",
      ),
    ).toBe("Subagent: Side chat title");

    expect(
      resolveThreadSurfaceTitle(
        {
          title: "Subagent: Research codebase",
          lineage: {
            rootThreadId,
            parentThreadId: rootThreadId,
            relationshipToParent: "subagent",
          },
        },
        "Thread",
      ),
    ).toBe("Research codebase");

    expect(
      resolveThreadSurfaceTitle(
        {
          title: "Subagent: Provider task",
          creationSource: "provider",
          lineage: {
            rootThreadId,
            parentThreadId: rootThreadId,
            relationshipToParent: "subagent",
          },
        },
        "Thread",
      ),
    ).toBe("Provider task");
  });
});
