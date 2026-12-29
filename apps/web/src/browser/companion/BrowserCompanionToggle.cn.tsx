import { useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { use } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

import { CompanionPageContext } from "./companionPageContext.cn";
import { resolveCompanionView, useCompanionStore } from "./companionStore.cn";
import { useCompanionPage } from "./useCompanionPage.cn";

export function BrowserCompanionToggle(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
  const gt = useGT();
  const shellContext = use(CompanionPageContext);
  const page = useCompanionPage(props.threadRef, props.tabId);
  const tab = useCompanionStore((state) => (page.tabKey ? state.tabs[page.tabKey] : undefined));
  const rules = useCompanionStore((state) => state.rules);
  const toggleTab = useCompanionStore((state) => state.toggleTab);
  // An app drawn as the page is already what the sidebar would show.
  if (page.tabKey === null || shellContext?.appPage) return null;
  const tabKey = page.tabKey;
  const view = resolveCompanionView(tab, rules, page.url);
  const actualOpen = shellContext?.open ?? view.open;
  const label = actualOpen
    ? gt`Collapse companion sidebar`
    : view.rule
      ? gt`Open companion sidebar (matching panel)`
      : gt`Open companion sidebar`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={actualOpen ? "secondary" : "ghost"}
          size="icon-xs"
          type="button"
          aria-label={label}
          aria-pressed={actualOpen}
          data-companion-toggle
          onClick={() => toggleTab(tabKey, { ...view, open: actualOpen })}
        />
      }
      label={label}
    >
      {actualOpen ? <PanelRightClose /> : <PanelRightOpen />}
      {!actualOpen && view.rule ? (
        <span
          aria-hidden
          data-companion-match-dot
          className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
        />
      ) : null}
    </SharedTooltipTrigger>
  );
}
