import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  createThreadGroupDestinationsCache,
  firstSendThreadGroup,
  threadGroupDestinations,
} from "./threadGroups.ts";

describe("threadGroupDestinations", () => {
  it("offers a new thread only where one can start, and names machines when they differ", () => {
    const local = EnvironmentId.make("local");
    const remote = EnvironmentId.make("remote");
    const offline = EnvironmentId.make("offline");
    const web = ProjectId.make("web");
    const destinations = (members: ReadonlyArray<readonly [EnvironmentId, string]>) =>
      threadGroupDestinations({
        members: members.map(([environmentId, projectId]) => ({
          environmentId,
          projectId: ProjectId.make(projectId),
        })),
        // The offline machine and the archived project take no new thread.
        projectLabel: ({ environmentId, projectId }) =>
          environmentId === offline || projectId === "archived" ? null : `Project ${projectId}`,
        environmentLabel: (environmentId) => `Machine ${environmentId}`,
      });

    // One place to start: the menu item opens its draft with no submenu.
    expect(
      destinations([
        [local, "web"],
        [local, "web"],
        [offline, "web"],
        [local, "archived"],
      ]),
    ).toEqual([
      {
        projectRef: { environmentId: local, projectId: web },
        projectLabel: "Project web",
        environmentLabel: null,
      },
    ]);
    expect(
      destinations([
        [local, "web"],
        [remote, "web"],
      ]).map((destination) => `${destination.projectLabel} on ${destination.environmentLabel}`),
    ).toEqual(["Project web on Machine local", "Project web on Machine remote"]);
  });

  it("keeps a group's destinations while they stay the same", () => {
    const local = EnvironmentId.make("local");
    const member = (groupId: string, projectId: string, archivedAt: string | null = null) => ({
      group: { id: groupId, name: groupId },
      archivedAt,
      environmentId: local,
      projectId: ProjectId.make(projectId),
    });
    const read = createThreadGroupDestinationsCache();
    const options = {
      projectLabel: ({ projectId }: { projectId: string }) => `Project ${projectId}`,
      environmentLabel: () => null,
      nests: () => true,
    };
    const first = read({ ...options, threads: [member("A", "web"), member("B", "api")] });
    // A new member in an existing project, and a change to another group, keep A's array.
    const second = read({
      ...options,
      threads: [member("A", "web"), member("A", "web"), member("B", "docs")],
    });
    expect(second("A")).toBe(first("A"));
    expect(second("B").map((destination) => destination.projectLabel)).toEqual(["Project docs"]);
    // fork: 只剩子组的外层组，从子组成员的项目里开新会话。
    const nested = member("child", "web");
    const parentOnly = read({
      ...options,
      threads: [{ ...nested, group: { ...nested.group, parents: [{ id: "P", name: "P" }] } }],
    });
    expect(parentOnly("P").map((destination) => destination.projectLabel)).toEqual(["Project web"]);
    // fork: 旧服务器存不下父级，不能当子组的目的地；顶层的外层组仍可用。
    const olderServer = read({
      ...options,
      nests: () => false,
      threads: [{ ...nested, group: { ...nested.group, parents: [{ id: "P", name: "P" }] } }],
    });
    expect(olderServer("child")).toEqual([]);
    expect(olderServer("P")).toHaveLength(1);
    // Archived members offer no destination.
    expect(read({ ...options, threads: [member("A", "web", "2026-01-01")] })("A")).toEqual([]);
  });
});

// fork: 草稿打开后组被移进了别的组；旧服务器会存下子组却丢掉父级。
it("starts a thread ungrouped where the group's new parents would be dropped", () => {
  const drafted = { id: "sub", name: "Sub" };
  const nested = { ...drafted, placedAt: 1, parents: [{ id: "outer", name: "Outer" }] };
  const threads = [{ group: nested }];
  expect(firstSendThreadGroup(drafted, threads, false)).toEqual({});
  expect(firstSendThreadGroup(drafted, threads, true)).toEqual({ group: nested });
  expect(firstSendThreadGroup(drafted, [], false)).toEqual({ group: drafted });
});
