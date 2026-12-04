import { EnvironmentId, ThreadId, type DesktopPortForward } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  canShowEnvironmentTerminalTool,
  canShowPortForwardTool,
  environmentTerminalThreadId,
  hasAnyEnvironmentTool,
  parsePortInput,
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

describe("hasAnyEnvironmentTool", () => {
  it("returns true only when at least one tool is visible", () => {
    expect(hasAnyEnvironmentTool({ showPortForward: false, showTerminal: false })).toBe(false);
    expect(hasAnyEnvironmentTool({ showPortForward: false, showTerminal: true })).toBe(true);
    expect(hasAnyEnvironmentTool({ showPortForward: true, showTerminal: false })).toBe(true);
  });
});
