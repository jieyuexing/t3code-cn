import { ThreadId, type DesktopPortForward, type EnvironmentId } from "@t3tools/contracts";

import type { ForwardLocality } from "~/state/portForwards";

export const ENVIRONMENT_TERMINAL_ID = "env-default";

export function environmentTerminalThreadId(environmentId: EnvironmentId): ThreadId {
  return ThreadId.make(`cn-env:${environmentId}`);
}

export function canShowEnvironmentTerminalTool(input: {
  readonly connected: boolean;
  readonly hasTerminalOperateScope: boolean;
}): boolean {
  return input.connected && input.hasTerminalOperateScope;
}

export function hasAnyEnvironmentTool(input: {
  readonly showPortForward: boolean;
  readonly showTerminal: boolean;
}): boolean {
  return input.showPortForward || input.showTerminal;
}

export function parsePortInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1 && port <= 65_535 ? port : null;
}

export function selectPortForwardsForEnvironment(
  forwards: ReadonlyArray<DesktopPortForward>,
  environmentId: EnvironmentId,
): ReadonlyArray<DesktopPortForward> {
  return forwards
    .filter((forward) => forward.environmentId === environmentId)
    .toSorted((left, right) => left.remotePort - right.remotePort);
}

export function canShowPortForwardTool(input: {
  readonly connected: boolean;
  readonly canForward: boolean;
  readonly hasTerminalOperateScope: boolean;
  readonly locality: ForwardLocality;
}): boolean {
  return (
    input.connected &&
    input.canForward &&
    input.hasTerminalOperateScope &&
    input.locality === "remote"
  );
}
