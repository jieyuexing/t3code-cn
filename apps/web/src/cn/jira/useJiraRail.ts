import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { resolveCompanionView, useCompanionStore } from "~/browser/companion/companionStore.cn";
import { useCompanionPage } from "~/browser/companion/useCompanionPage.cn";
import type { RightPanelSurface, ThreadRightPanelState } from "~/rightPanelStore";

import { useJiraFeedStore } from "./jiraFeedStore";
import { JIRA_TARGET } from "./jiraTarget";
import { useEnvironmentHasIssues } from "./useEnvironmentHasIssues";

type PreviewTab = Extract<RightPanelSurface, { kind: "preview"; resourceId: string }>;

const isPreviewTab = (surface: RightPanelSurface | undefined): surface is PreviewTab =>
  surface?.kind === "preview" && surface.resourceId !== null;

/** A request left by a click that never produced a browser tab must not open a sidebar later. */
const REQUEST_LIFETIME_MS = 10_000;

/**
 * The rail's Jira button: opens the Jira sidebar beside the browser tab, or asks for it to open
 * once a new browser tab exists. `owner` is the thread the panel belongs to, which a pinned
 * browser keeps apart from the thread on screen.
 */
export function useJiraRail(props: {
  readonly owner: ScopedThreadRef;
  readonly panel: Pick<ThreadRightPanelState, "isOpen" | "activeSurfaceId" | "surfaces">;
  readonly onActivate: (surface: RightPanelSurface) => void;
  readonly browser: { readonly available: boolean; readonly open: () => void } | undefined;
}) {
  const { owner, panel, onActivate, browser } = props;
  const hasIssues = useEnvironmentHasIssues(owner.environmentId);
  const openTabWithTarget = useCompanionStore((state) => state.openTabWithTarget);
  const closeTab = useCompanionStore((state) => state.closeTab);
  const requestOpen = useCompanionStore((state) => state.requestOpen);
  const clearRequest = useCompanionStore((state) => state.clearRequest);
  const rules = useCompanionStore((state) => state.rules);

  const active = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
  const surface = isPreviewTab(active) ? active : panel.surfaces.find(isPreviewTab);
  const page = useCompanionPage(owner, surface?.resourceId ?? null);
  const tab = useCompanionStore((state) => (page.tabKey ? state.tabs[page.tabKey] : undefined));
  const view = resolveCompanionView(tab, rules, page.url);
  const visibleTabKey = useJiraFeedStore((state) => state.visibleTabKey);
  const showing =
    panel.isOpen &&
    surface !== undefined &&
    surface.id === panel.activeSurfaceId &&
    view.open &&
    (tab?.open || (page.tabKey !== null && visibleTabKey === page.tabKey)) &&
    view.target?.kind === "direct-feed" &&
    view.target.feedId === JIRA_TARGET.feedId;

  const click = () => {
    if (surface !== undefined && page.tabKey !== null) {
      if (showing) {
        closeTab(page.tabKey, view.ruleKey);
        return;
      }
      openTabWithTarget(page.tabKey, JIRA_TARGET, view.ruleKey);
      onActivate(surface);
      return;
    }
    const threadKey = scopedThreadKey(owner);
    const request = { ...JIRA_TARGET };
    requestOpen(threadKey, request);
    setTimeout(() => {
      if (useCompanionStore.getState().pendingByThread[threadKey] === request)
        clearRequest(threadKey);
    }, REQUEST_LIFETIME_MS);
    browser?.open();
  };

  return { available: hasIssues && browser?.available === true, showing, click };
}
