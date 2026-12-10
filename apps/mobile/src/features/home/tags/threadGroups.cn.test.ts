import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import {
  buildGroupMembersChanges,
  collectMobileThreadGroupOptions,
  findExistingGroupByName,
  normalizeGroupNameInput,
} from "./threadGroups.cn";

const makeMember = (
  id: string,
  group: { id: string; name: string } | null,
  over: { archivedAt?: string | null } = {},
) =>
  ({
    id,
    environmentId: "env-1",
    group,
    archivedAt: over.archivedAt ?? null,
    deletedAt: null,
  }) as unknown as EnvironmentThreadShell;

describe("mobile threadGroups.cn", () => {
  it("validates group names", () => {
    expect(normalizeGroupNameInput("   ")).toEqual({ ok: false, error: "分组名不能为空" });
    expect(normalizeGroupNameInput("line1\nline2")).toEqual({
      ok: false,
      error: "分组名只能是单行文本，不能包含控制字符",
    });
    expect(normalizeGroupNameInput("  GWH  ")).toEqual({ ok: true, value: "GWH" });
  });

  it("collects visible groups with member counts and matches existing names case-insensitively", () => {
    const threads = [
      makeMember("t1", { id: "g-osn", name: "OSN" }),
      makeMember("t2", { id: "g-gwh", name: "GWH" }),
      makeMember("t3", { id: "g-gwh", name: "GWH" }),
      makeMember("t4", { id: "g-arch", name: "Archived" }, { archivedAt: "2026-12-01T00:00:00Z" }),
      makeMember("t5", null),
    ];
    const options = collectMobileThreadGroupOptions(threads);
    expect(options).toEqual([
      { group: { id: "g-gwh", name: "GWH" }, count: 2 },
      { group: { id: "g-osn", name: "OSN" }, count: 1 },
    ]);
    expect(findExistingGroupByName(options, "gwh")).toEqual({ id: "g-gwh", name: "GWH" });
    expect(findExistingGroupByName(options, "unknown")).toBeNull();
  });

  it("builds rename and dissolve changes across all members including archived threads", () => {
    const t1 = makeMember("t1", { id: "g-gwh", name: "GWH" });
    const t2 = makeMember(
      "t2",
      { id: "g-gwh", name: "GWH" },
      { archivedAt: "2026-12-01T00:00:00Z" },
    );
    const t3 = makeMember("t3", { id: "g-osn", name: "OSN" });

    expect(buildGroupMembersChanges([t1, t2, t3], "g-gwh", { id: "g-gwh", name: "GWH-2" })).toEqual(
      [
        { thread: t1, group: { id: "g-gwh", name: "GWH-2" } },
        { thread: t2, group: { id: "g-gwh", name: "GWH-2" } },
      ],
    );
    expect(buildGroupMembersChanges([t1, t2, t3], "g-gwh", null)).toEqual([
      { thread: t1, group: null },
      { thread: t2, group: null },
    ]);
  });
});
