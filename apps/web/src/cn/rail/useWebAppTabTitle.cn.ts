/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import type { RightPanelSurface } from "~/rightPanelStore";

import { useWebAppStore } from "./webAppStore.cn";
import { JIRA_APP_KEY } from "./webApps.logic.cn";

/** The name of an app drawn as a tab's page: such a tab has no address or title of its own yet. */
export function useWebAppTabTitle(
  surface: RightPanelSurface,
  pageUrl: string | null,
): string | null {
  const isJira = useWebAppStore(
    (state) =>
      surface.kind === "preview" &&
      state.claims.some(
        (claim) => claim.appKey === JIRA_APP_KEY && claim.tabId === surface.resourceId,
      ),
  );
  return isJira && pageUrl === null ? "Jira" : null;
}
