import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { previewNavStatus, useThreadPreviewState } from "~/previewStateStore";
import { useProject, useThreadShell } from "~/state/entities";

import { companionTabKey } from "./companionStore.cn";

export interface CompanionPage {
  readonly tabId: string | null;
  readonly tabKey: string | null;
  readonly url: string;
  readonly title: string | null;
}

/** The browser tab's address and title, read the way the preview view reads them. */
export function useCompanionPage(
  threadRef: ScopedThreadRef,
  requestedTabId: string | null | undefined,
): CompanionPage {
  const previewState = useThreadPreviewState(threadRef);
  const tabId = requestedTabId ?? previewState.activeTabId ?? null;
  const snapshot = tabId ? (previewState.sessions[tabId] ?? null) : null;
  const overlay = tabId ? (previewState.desktopByTabId[tabId] ?? null) : null;
  const status = previewNavStatus(snapshot, overlay);
  return {
    tabId,
    tabKey: tabId ? companionTabKey(threadRef, tabId) : null,
    url: status._tag === "Idle" ? "" : status.url,
    title: status._tag === "Idle" ? null : (status.title ?? null),
  };
}

/** The thread's checkout: its worktree, or else the project root. */
export function useThreadWorkspaceRoot(threadRef: ScopedThreadRef): string | null {
  const shell = useThreadShell(threadRef);
  const project = useProject(
    shell ? scopeProjectRef(threadRef.environmentId, shell.projectId) : null,
  );
  return shell?.worktreePath ?? project?.workspaceRoot ?? null;
}
