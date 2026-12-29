import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { use } from "react";

import { StreamedPageContext } from "~/browser/companion/companionPageContext.cn";
import { rendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { useOpenLink } from "~/browser/useOpenLink";
import { previewBridge } from "~/components/preview/previewBridge";
import { readThreadPreviewState, rememberPreviewUrl } from "~/previewStateStore";
import { usePrimaryEnvironmentId } from "~/state/environments";

/**
 * Loads an issue page in the browser tab the list is drawn in or beside. A streamed tab is steered
 * through its own page, which refuses while this viewer does not control it.
 */
export function useOpenJiraIssue(threadRef: ScopedThreadRef, tabId: string | null) {
  const openLink = useOpenLink(threadRef);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const steerStreamedPage = use(StreamedPageContext);
  return async (url: string) => {
    const state = readThreadPreviewState(threadRef);
    const snapshot = tabId ? (state.sessions[tabId] ?? null) : null;
    if (tabId && snapshot) {
      const streamed =
        snapshot.runtime === "server" &&
        !rendersServerTabNatively(threadRef.environmentId, primaryEnvironmentId, snapshot);
      if (!streamed && previewBridge) {
        await previewBridge.navigate(previewRuntimeTabId(threadRef, state.serverEpoch, tabId), url);
        rememberPreviewUrl(threadRef, url);
        return;
      }
      if (streamed && steerStreamedPage) {
        if (!(await steerStreamedPage.current?.(url))) {
          throw new Error("This browser tab cannot be steered from here.");
        }
        return;
      }
    }
    await openLink(url);
  };
}
