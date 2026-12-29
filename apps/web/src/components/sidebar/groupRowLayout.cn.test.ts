import type { SidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { workingSoloRow } from "./groupRowLayout.cn";

const localEnv = EnvironmentId.make("local");
const remoteEnv = EnvironmentId.make("remote");

const placed = (layout: SidebarRowLayout) =>
  [...layout.top, ...layout.middle, ...layout.bottom].map((token) => token.id);

describe("workingSoloRow", () => {
  it("returns null outside Working or when disabled", () => {
    expect(workingSoloRow("active", { environmentId: localEnv }, localEnv, "", true)).toBeNull();
    expect(workingSoloRow("working", { environmentId: localEnv }, localEnv, "", false)).toBeNull();
  });

  it("shows environment only for remote threads unless hidden, and keeps title single-line", () => {
    const local = workingSoloRow("working", { environmentId: localEnv }, localEnv, "", true)!;
    expect(local.layout.top.map((t) => t.id)).toEqual(["title", "subagents"]);
    expect(local.layout.top[0]?.form).not.toBe("wrap");

    const remote = workingSoloRow("working", { environmentId: remoteEnv }, localEnv, "", true)!;
    expect(remote.layout.top.map((t) => t.id)).toEqual(["title", "environment", "subagents"]);

    const envHidden = workingSoloRow(
      "working",
      { environmentId: remoteEnv },
      localEnv,
      "environment,subagents",
      true,
    )!;
    expect(envHidden.layout.top.map((t) => t.id)).toEqual(["title"]);
  });

  it("shares cached objects and puts the date on the bottom line unless hidden", () => {
    expect(workingSoloRow("working", { environmentId: localEnv }, localEnv, "", true)).toBe(
      workingSoloRow("working", { environmentId: localEnv }, localEnv, "", true),
    );

    const shown = workingSoloRow("working", { environmentId: localEnv }, localEnv, "", true)!;
    expect(shown.layout.bottom.map((t) => t.id)).toEqual(["activeDate"]);

    const dateHidden = workingSoloRow(
      "working",
      { environmentId: localEnv },
      localEnv,
      "activeDate",
      true,
    )!;
    expect(placed(dateHidden.layout)).not.toContain("activeDate");
  });
});
