import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { DeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import { ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type DesktopPortForward } from "@t3tools/contracts/ipc";
import { type ScopedProjectRef, type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";

import type { DraftId } from "~/composerDraftStore";
import type { ForwardLocality } from "~/state/portForwards";

export const ENVIRONMENT_TERMINAL_ID = "env-default";
const HOST_POWER_ROUTE_PATH = "/host/power";

export type HostPowerAction = "restart" | "shutdown";

export function environmentTerminalThreadId(environmentId: EnvironmentId): ThreadId {
  return ThreadId.make(`cn-env:${environmentId}`);
}

export function canShowEnvironmentTerminalTool(input: {
  readonly connected: boolean;
  readonly hasTerminalOperateScope: boolean;
}): boolean {
  return input.connected && input.hasTerminalOperateScope;
}

export function canShowFileTransferTool(input: {
  readonly connected: boolean;
  readonly hasFilesystemReadScope: boolean;
}): boolean {
  return input.connected && input.hasFilesystemReadScope;
}

export function canShowHostPowerTools(input: {
  readonly connected: boolean;
  readonly hasRelayConfigureScope: boolean;
}): boolean {
  return input.connected && input.hasRelayConfigureScope;
}

export function doesEnvironmentNameMatch(input: string, environmentLabel: string): boolean {
  const expected = environmentLabel.trim();
  return expected.length > 0 && input.trim() === expected;
}

export function buildHostPowerUrl(access: DeviceHubAccess): string {
  const search = new URLSearchParams(Object.entries(access.query));
  const queryString = search.toString();
  return queryString.length > 0
    ? `${access.httpBase}${HOST_POWER_ROUTE_PATH}?${queryString}`
    : `${access.httpBase}${HOST_POWER_ROUTE_PATH}`;
}

export function hasAnyEnvironmentTool(input: {
  readonly showPortForward: boolean;
  readonly showTerminal: boolean;
  readonly showFileTransfer?: boolean | undefined;
  readonly showHostPower?: boolean | undefined;
}): boolean {
  return (
    input.showPortForward ||
    input.showTerminal ||
    Boolean(input.showFileTransfer) ||
    Boolean(input.showHostPower)
  );
}

export type EnvironmentFileTransferTarget =
  | { readonly kind: "server"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "draft"; readonly draftId: DraftId; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "project"; readonly projectRef: ScopedProjectRef }
  | { readonly kind: "none" };

export interface FileTransferThreadCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly updatedAt: DateTime.DateTime | string | number;
  readonly archivedAt: DateTime.DateTime | string | number | null;
  readonly deletedAt: DateTime.DateTime | string | number | null;
}

export interface FileTransferDraftCandidate {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly createdAt: string;
  readonly promotedTo?: ScopedThreadRef | null | undefined;
}

export interface FileTransferProjectCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly updatedAt: DateTime.DateTime | string | number;
  readonly archivedAt?: DateTime.DateTime | string | number | null | undefined;
  readonly isScratch?: true | undefined;
}

function toEpochMs(value: DateTime.DateTime | string | number): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return DateTime.toEpochMillis(value);
}

export function resolveEnvironmentFileTransferTarget(input: {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<FileTransferThreadCandidate>;
  readonly draftEntries: ReadonlyArray<readonly [string, FileTransferDraftCandidate]>;
  readonly projects: ReadonlyArray<FileTransferProjectCandidate>;
}): EnvironmentFileTransferTarget {
  const latestThread = input.threads
    .filter(
      (thread) =>
        thread.environmentId === input.environmentId &&
        thread.deletedAt === null &&
        thread.archivedAt === null,
    )
    .toSorted((left, right) => toEpochMs(right.updatedAt) - toEpochMs(left.updatedAt))[0];

  if (latestThread) {
    return {
      kind: "server",
      threadRef: scopeThreadRef(latestThread.environmentId, latestThread.id),
    };
  }

  const activeProjects = input.projects
    .filter(
      (project) =>
        project.environmentId === input.environmentId && (project.archivedAt ?? null) === null,
    )
    .toSorted((left, right) => {
      if (Boolean(left.isScratch) !== Boolean(right.isScratch)) {
        return left.isScratch ? 1 : -1;
      }
      return toEpochMs(right.updatedAt) - toEpochMs(left.updatedAt);
    });

  const activeProjectIds = new Set(activeProjects.map((project) => project.id));

  const latestDraft = input.draftEntries
    .filter(
      ([, draft]) =>
        draft.environmentId === input.environmentId &&
        draft.promotedTo == null &&
        activeProjectIds.has(draft.projectId),
    )
    .toSorted(([, left], [, right]) => toEpochMs(right.createdAt) - toEpochMs(left.createdAt))[0];

  if (latestDraft) {
    const [draftId, draft] = latestDraft;
    return {
      kind: "draft",
      draftId: draftId as DraftId,
      threadRef: scopeThreadRef(draft.environmentId, draft.threadId),
    };
  }

  const latestProject = activeProjects[0];
  if (latestProject) {
    return {
      kind: "project",
      projectRef: scopeProjectRef(latestProject.environmentId, latestProject.id),
    };
  }

  return { kind: "none" };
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
