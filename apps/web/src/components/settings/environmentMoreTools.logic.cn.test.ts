import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type DesktopPortForward } from "@t3tools/contracts/ipc";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHostPowerUrl,
  canShowEnvironmentTerminalTool,
  canShowFileTransferTool,
  canShowHostPowerTools,
  canShowPortForwardTool,
  doesEnvironmentNameMatch,
  environmentTerminalThreadId,
  hasAnyEnvironmentTool,
  parsePortInput,
  resolveEnvironmentFileTransferTarget,
  selectPortForwardsForEnvironment,
} from "./environmentMoreTools.logic.cn";

describe("parsePortInput", () => {
  it("accepts valid TCP ports and rejects out-of-range or non-numeric input", () => {
    expect(parsePortInput("3000")).toBe(3000);
    expect(parsePortInput(" 1 ")).toBe(1);
    expect(parsePortInput("65535")).toBe(65_535);
    expect(parsePortInput("0")).toBeNull();
    expect(parsePortInput("65536")).toBeNull();
    expect(parsePortInput("-1")).toBeNull();
    expect(parsePortInput("3000a")).toBeNull();
    expect(parsePortInput("")).toBeNull();
  });
});

describe("selectPortForwardsForEnvironment", () => {
  it("filters to the target environment and sorts by remote port ascending", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const forwards: ReadonlyArray<DesktopPortForward> = [
      { environmentId: envA, remotePort: 8080, localPort: 18080 },
      { environmentId: envB, remotePort: 3000, localPort: 13000 },
      { environmentId: envA, remotePort: 3001, localPort: 13001 },
    ];
    expect(selectPortForwardsForEnvironment(forwards, envA)).toEqual([
      { environmentId: envA, remotePort: 3001, localPort: 13001 },
      { environmentId: envA, remotePort: 8080, localPort: 18080 },
    ]);
  });
});

describe("canShowPortForwardTool", () => {
  it("requires connected remote desktop tunnel access and terminal operate permission", () => {
    expect(
      canShowPortForwardTool({
        connected: true,
        canForward: true,
        hasTerminalOperateScope: true,
        locality: "remote",
      }),
    ).toBe(true);
    expect(
      canShowPortForwardTool({
        connected: true,
        canForward: false,
        hasTerminalOperateScope: true,
        locality: "remote",
      }),
    ).toBe(false);
    expect(
      canShowPortForwardTool({
        connected: true,
        canForward: true,
        hasTerminalOperateScope: true,
        locality: "local",
      }),
    ).toBe(false);
    expect(
      canShowPortForwardTool({
        connected: true,
        canForward: true,
        hasTerminalOperateScope: false,
        locality: "remote",
      }),
    ).toBe(false);
    expect(
      canShowPortForwardTool({
        connected: false,
        canForward: true,
        hasTerminalOperateScope: true,
        locality: "remote",
      }),
    ).toBe(false);
  });
});

describe("environmentTerminalThreadId", () => {
  it("builds a deterministic cn-env pseudo threadId", () => {
    expect(environmentTerminalThreadId(EnvironmentId.make("desktop-1"))).toBe(
      ThreadId.make("cn-env:desktop-1"),
    );
  });
});

describe("canShowEnvironmentTerminalTool", () => {
  it("requires a connected environment with terminal operate permission", () => {
    expect(canShowEnvironmentTerminalTool({ connected: true, hasTerminalOperateScope: true })).toBe(
      true,
    );
    expect(
      canShowEnvironmentTerminalTool({ connected: false, hasTerminalOperateScope: true }),
    ).toBe(false);
    expect(
      canShowEnvironmentTerminalTool({ connected: true, hasTerminalOperateScope: false }),
    ).toBe(false);
  });
});

describe("canShowFileTransferTool", () => {
  it("requires a connected environment with filesystem read permission", () => {
    expect(canShowFileTransferTool({ connected: true, hasFilesystemReadScope: true })).toBe(true);
    expect(canShowFileTransferTool({ connected: false, hasFilesystemReadScope: true })).toBe(false);
    expect(canShowFileTransferTool({ connected: true, hasFilesystemReadScope: false })).toBe(false);
  });
});

describe("canShowHostPowerTools", () => {
  it("requires a connected environment with relay configure admin permission", () => {
    expect(canShowHostPowerTools({ connected: true, hasRelayConfigureScope: true })).toBe(true);
    expect(canShowHostPowerTools({ connected: false, hasRelayConfigureScope: true })).toBe(false);
    expect(canShowHostPowerTools({ connected: true, hasRelayConfigureScope: false })).toBe(false);
  });
});

describe("doesEnvironmentNameMatch", () => {
  it("requires exact trimmed match against a non-empty environment display name", () => {
    expect(doesEnvironmentNameMatch("Mac Studio", "Mac Studio")).toBe(true);
    expect(doesEnvironmentNameMatch("  Mac Studio  ", "Mac Studio")).toBe(true);
    expect(doesEnvironmentNameMatch("mac studio", "Mac Studio")).toBe(false);
    expect(doesEnvironmentNameMatch("Mac", "Mac Studio")).toBe(false);
    expect(doesEnvironmentNameMatch("", "")).toBe(false);
    expect(doesEnvironmentNameMatch("   ", "   ")).toBe(false);
  });
});

describe("buildHostPowerUrl", () => {
  it("builds cookie or wsTicket authenticated host power URLs", () => {
    expect(
      buildHostPowerUrl({
        httpBase: "http://127.0.0.1:3773/api/cn",
        wsBase: "ws://127.0.0.1:3773/api/cn",
        query: {},
        credentials: true,
      }),
    ).toBe("http://127.0.0.1:3773/api/cn/host/power");
    expect(
      buildHostPowerUrl({
        httpBase: "https://remote.example.com/api/cn",
        wsBase: "wss://remote.example.com/api/cn",
        query: { wsTicket: "tkt-1" },
        credentials: false,
      }),
    ).toBe("https://remote.example.com/api/cn/host/power?wsTicket=tkt-1");
  });
});

describe("hasAnyEnvironmentTool", () => {
  it("returns true only when at least one tool is visible", () => {
    expect(
      hasAnyEnvironmentTool({
        showPortForward: false,
        showTerminal: false,
        showFileTransfer: false,
        showHostPower: false,
      }),
    ).toBe(false);
    expect(
      hasAnyEnvironmentTool({
        showPortForward: false,
        showTerminal: true,
        showFileTransfer: false,
      }),
    ).toBe(true);
    expect(
      hasAnyEnvironmentTool({
        showPortForward: true,
        showTerminal: false,
        showFileTransfer: false,
      }),
    ).toBe(true);
    expect(
      hasAnyEnvironmentTool({
        showPortForward: false,
        showTerminal: false,
        showFileTransfer: true,
      }),
    ).toBe(true);
    expect(
      hasAnyEnvironmentTool({
        showPortForward: false,
        showTerminal: false,
        showFileTransfer: false,
        showHostPower: true,
      }),
    ).toBe(true);
  });
});

describe("resolveEnvironmentFileTransferTarget", () => {
  const envTarget = EnvironmentId.make("env-target");
  const envOther = EnvironmentId.make("env-other");
  const projA = ProjectId.make("proj-a");

  it("prefers the most recently updated active server thread on the target environment", () => {
    const result = resolveEnvironmentFileTransferTarget({
      environmentId: envTarget,
      threads: [
        {
          environmentId: envTarget,
          id: ThreadId.make("t-archived"),
          updatedAt: DateTime.makeUnsafe(3000),
          archivedAt: DateTime.makeUnsafe(2500),
          deletedAt: null,
        },
        {
          environmentId: envOther,
          id: ThreadId.make("t-other-env"),
          updatedAt: DateTime.makeUnsafe(4000),
          archivedAt: null,
          deletedAt: null,
        },
        {
          environmentId: envTarget,
          id: ThreadId.make("t-older"),
          updatedAt: DateTime.makeUnsafe(1000),
          archivedAt: null,
          deletedAt: null,
        },
        {
          environmentId: envTarget,
          id: ThreadId.make("t-latest"),
          updatedAt: DateTime.makeUnsafe(2000),
          archivedAt: null,
          deletedAt: null,
        },
      ],
      draftEntries: [],
      projects: [],
    });

    expect(result).toEqual({
      kind: "server",
      threadRef: { environmentId: envTarget, threadId: ThreadId.make("t-latest") },
    });
  });

  it("falls back to an unpromoted draft thread when no active server thread exists", () => {
    const result = resolveEnvironmentFileTransferTarget({
      environmentId: envTarget,
      threads: [],
      draftEntries: [
        [
          "draft-promoted",
          {
            environmentId: envTarget,
            threadId: ThreadId.make("t-promoted"),
            projectId: projA,
            createdAt: "2026-12-04T09:00:00.000Z",
            promotedTo: { environmentId: envTarget, threadId: ThreadId.make("t-real") },
          },
        ],
        [
          "draft-active",
          {
            environmentId: envTarget,
            threadId: ThreadId.make("t-draft"),
            projectId: projA,
            createdAt: "2026-12-04T08:00:00.000Z",
            promotedTo: null,
          },
        ],
      ],
      projects: [
        {
          environmentId: envTarget,
          id: projA,
          updatedAt: "2026-12-04T07:00:00.000Z",
          archivedAt: null,
        },
      ],
    });

    expect(result).toEqual({
      kind: "draft",
      draftId: "draft-active",
      threadRef: { environmentId: envTarget, threadId: ThreadId.make("t-draft") },
    });
  });

  it("falls back to a non-scratch active project, then none when environment has no projects", () => {
    const withProject = resolveEnvironmentFileTransferTarget({
      environmentId: envTarget,
      threads: [],
      draftEntries: [],
      projects: [
        {
          environmentId: envTarget,
          id: ProjectId.make("proj-scratch"),
          updatedAt: "2026-12-04T09:00:00.000Z",
          archivedAt: null,
          isScratch: true,
        },
        {
          environmentId: envTarget,
          id: projA,
          updatedAt: "2026-12-04T08:00:00.000Z",
          archivedAt: null,
        },
      ],
    });

    expect(withProject).toEqual({
      kind: "project",
      projectRef: { environmentId: envTarget, projectId: projA },
    });

    expect(
      resolveEnvironmentFileTransferTarget({
        environmentId: envTarget,
        threads: [],
        draftEntries: [],
        projects: [],
      }),
    ).toEqual({ kind: "none" });
  });

  it("skips a leftover draft whose project is gone when the environment has no projects", () => {
    expect(
      resolveEnvironmentFileTransferTarget({
        environmentId: envTarget,
        threads: [],
        draftEntries: [
          [
            "draft-orphan",
            {
              environmentId: envTarget,
              threadId: ThreadId.make("t-orphan"),
              projectId: projA,
              createdAt: "2026-12-04T09:00:00.000Z",
              promotedTo: null,
            },
          ],
        ],
        projects: [],
      }),
    ).toEqual({ kind: "none" });
  });
});
