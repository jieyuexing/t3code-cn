import { EnvironmentId, type DesktopPortForward } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  canShowPortForwardTool,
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
