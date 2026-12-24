import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { useOpenLink } from "~/browser/useOpenLink";
import { previewBridge } from "~/components/preview/previewBridge";
import { readThreadPreviewState, rememberPreviewUrl } from "~/previewStateStore";

/**
 * Loads an issue page in the browser tab the sidebar sits beside. A desktop tab navigates in
 * place, so the list stays; a server-rendered tab cannot be steered from here and falls back to
 * the usual in-app open.
 */
export function useOpenJiraIssue(threadRef: ScopedThreadRef, tabId: string | null) {
  const openLink = useOpenLink(threadRef);
  return async (url: string) => {
    const state = readThreadPreviewState(threadRef);
    const snapshot = tabId ? (state.sessions[tabId] ?? null) : null;
    if (tabId && previewBridge && snapshot && snapshot.runtime !== "server") {
      await previewBridge.navigate(previewRuntimeTabId(threadRef, state.serverEpoch, tabId), url);
      rememberPreviewUrl(threadRef, url);
      return;
    }
    await openLink(url);
  };
}
