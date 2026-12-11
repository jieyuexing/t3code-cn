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
    expect(placed(visible.layout)).toEqual([
      "projectIcon",
      "title",
      "environment",
      "activeDate",
      "tags",
    ]);
    expect(visible.layout.bottom.map((token) => token.id)).toEqual(["activeDate", "tags"]);
    expect(visible.layout.keepLines).toEqual([]);
  });

  it("shares one object for each combination and leaves other groups alone", () => {
    const differences = differencesOf(member("opus"), member("sonnet"));
    expect(visibleGroupDifferences(differences, "agents")).toBe(
      visibleGroupDifferences(differences, "agents"),
    );
    expect(visibleGroupDifferences(differences, "activeDate,tags")).toBe(differences);
    const sameModel = differencesOf(member("opus"), member("opus"));
    expect(visibleGroupDifferences(sameModel, "agents,activeDate,tags")).toBe(sameModel);
  });

  it("wraps the title when the user's title wraps", () => {
    const differences = differencesOf(member("opus"), member("opus"));
    const title = (layout: SidebarRowLayout) =>
      [...layout.top, ...layout.middle, ...layout.bottom].find((token) => token.id === "title");
    expect(title(differences.layout)?.form).not.toBe("wrap");
    const visible = visibleGroupDifferences(differences, "title:wrap");
    expect(title(visible.layout)?.form).toBe("wrap");
    expect(visibleGroupDifferences(differences, "title:wrap")).toBe(visible);
  });

  it("puts the date and tags under the title unless the panel hides them", () => {
    const differences = differencesOf(member("opus"), member("opus"));
    expect(placed(differences.layout)).not.toContain("tags");
    const shown = visibleGroupDifferences(differences, "");
    expect(shown.layout.bottom.map((token) => token.id)).toEqual(["activeDate", "tags"]);
    const tagsHidden = visibleGroupDifferences(differences, "tags");
    expect(tagsHidden.layout.bottom.map((token) => token.id)).toEqual(["activeDate"]);
    expect(placed(tagsHidden.layout)).not.toContain("tags");
  });

  it("pushes the tags to the end of the line when the panel puts them after a spacer", () => {
    const differences = differencesOf(member("opus"), member("opus"));
    const right = visibleGroupDifferences(differences, "tags:right");
    expect(right.layout.bottom.map((token) => token.id)).toEqual(["activeDate", "spacer", "tags"]);
    const hiddenTags = visibleGroupDifferences(differences, "tags,tags:right");
    expect(hiddenTags.layout.bottom.map((token) => token.id)).toEqual(["activeDate"]);
  });
});
