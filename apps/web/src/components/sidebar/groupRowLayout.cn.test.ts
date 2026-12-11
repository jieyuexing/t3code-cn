import { groupDifferences } from "@t3tools/client-runtime/state/thread-groups";
import type { SidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import { describe, expect, it } from "vite-plus/test";

import { visibleGroupDifferences } from "./groupRowLayout.cn";

const member = (model: string, environmentId = "env") =>
  ({
    environmentId,
    projectId: "p",
    modelSelection: { instanceId: "claude", model },
  }) as Parameters<typeof groupDifferences>[0][number];

const differencesOf = (...members: ReturnType<typeof member>[]) =>
  groupDifferences(members, (t) => `${t.environmentId}:${t.projectId}`);

const placed = (layout: SidebarRowLayout) =>
  [...layout.top, ...layout.middle, ...layout.bottom].map((token) => token.id);

describe("visibleGroupDifferences", () => {
  it("drops a hidden provider's model name and folds the second line it no longer needs", () => {
    const differences = differencesOf(member("opus"), member("sonnet", "other"));
    expect(differences.multiline).toBe(true);
    const visible = visibleGroupDifferences(differences, "agents");
    expect(visible.model).toBe(false);
    expect(visible.multiline).toBe(false);
    expect(placed(visible.layout)).toEqual(["projectIcon", "title", "environment"]);
    expect(visible.layout.bottom).toEqual([]);
    expect(visible.layout.keepLines).toEqual([]);
  });

  it("shares one object for each combination and leaves other groups alone", () => {
    const differences = differencesOf(member("opus"), member("sonnet"));
    expect(visibleGroupDifferences(differences, "agents")).toBe(
      visibleGroupDifferences(differences, "agents"),
    );
    expect(visibleGroupDifferences(differences, "")).toBe(differences);
    const sameModel = differencesOf(member("opus"), member("opus"));
    expect(visibleGroupDifferences(sameModel, "agents")).toBe(sameModel);
  });
});
