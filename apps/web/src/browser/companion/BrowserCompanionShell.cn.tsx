import { T, useGT } from "gt-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { JIRA_TARGET } from "~/cn/jira/jiraTarget";
import { useEnvironmentHasIssues } from "~/cn/jira/useEnvironmentHasIssues";
import { isJiraAppTab, useWebAppStore } from "~/cn/rail/webAppStore.cn";
import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn, randomUUID } from "~/lib/utils";

import { CompanionHeader } from "./CompanionHeader.cn";
import {
  CompanionPageContext,
  StreamedPageContext,
  type SteerStreamedPage,
} from "./companionPageContext.cn";
import { clampCompanionWidth, resolveCompanionView, useCompanionStore } from "./companionStore.cn";
import { CompanionTargetView, getAvailableCompanionTargets } from "./companionAdapters.cn";
import { companionTargetKey, type CompanionTarget } from "./types.cn";
import { useCompanionPage, useThreadWorkspaceRoot } from "./useCompanionPage.cn";

/** Below this width the sidebar would squeeze the page, so the two share the panel one at a time or stacked. */
const WIDE_LAYOUT_MIN_WIDTH = 820;

function pageTitle(url: string, title: string | null): string {
  if (title) return title;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Puts the companion sidebar beside the browser page inside the panel, never over it: the page's
 * native webview is drawn above all HTML, so it is made narrower, shorter or hidden instead.
 */
export function BrowserCompanionShell(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
  readonly visible: boolean;
  /**
   * The page, told whether it may show itself. `covered` means its tab is still in front and only
   * the sidebar is drawn over it, so whatever the sidebar steers the page through must stay up.
   */
  readonly children: (pageVisible: boolean, covered: boolean) => ReactNode;
}) {
  const gt = useGT();
  const { threadRef, visible, children } = props;
  const workspaceRoot = useThreadWorkspaceRoot(threadRef);
  const page = useCompanionPage(threadRef, props.tabId);
  const tab = useCompanionStore((state) => (page.tabKey ? state.tabs[page.tabKey] : undefined));
  const rules = useCompanionStore((state) => state.rules);
  const width = useCompanionStore((state) => state.width);
  const narrowMode = useCompanionStore((state) => state.narrowMode);
  const openTabWithTarget = useCompanionStore((state) => state.openTabWithTarget);
  const closeTab = useCompanionStore((state) => state.closeTab);
  const addRule = useCompanionStore((state) => state.addRule);
  const removeRule = useCompanionStore((state) => state.removeRule);
  const setWidth = useCompanionStore((state) => state.setWidth);
  const setNarrowMode = useCompanionStore((state) => state.setNarrowMode);
  const appTab = useWebAppStore(
    (state) =>
      page.tabId !== null && isJiraAppTab(state.claims, scopedThreadKey(threadRef), page.tabId),
  );
  const hasIssues = useEnvironmentHasIssues(threadRef.environmentId);
  const available = getAvailableCompanionTargets(threadRef.environmentId, hasIssues);
  const [containerWidth, setContainerWidth] = useState<number | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [choosingTabKey, setChoosingTabKey] = useState<string | null>(null);
  const steerStreamedPage = useRef<SteerStreamedPage | null>(null);

  const view = resolveCompanionView(tab, rules, page.url);
  const tabKey = page.tabKey;
  const narrow = containerWidth !== null && containerWidth < WIDE_LAYOUT_MIN_WIDTH;
  const autoSwapSuppressed =
    (containerWidth === null || narrow) && narrowMode === "swap" && !tab?.open;
  // Until a ticket loads, the Jira app's tab shows the list as its page, so none goes beside it.
  const appPageTabKey = appTab && page.url === "" ? tabKey : null;
  const listInPage =
    appPageTabKey !== null &&
    view.target !== null &&
    companionTargetKey(view.target) === companionTargetKey(JIRA_TARGET);
  const open = tabKey !== null && view.open && !autoSwapSuppressed && !listInPage;
  const choosing = open && choosingTabKey === tabKey;
  const swapped = open && narrow && narrowMode === "swap";
  const layout = !open ? "closed" : !narrow ? "wide" : narrowMode;
  const displayWidth = dragWidth ?? width;

  const observeContainer = useStableCallback((element: HTMLDivElement | null) => {
    if (element === null) return;
    return observeResize(element, ([entry]) => setContainerWidth(entry?.contentRect.width ?? null));
  });

  const pick = (target: CompanionTarget) => {
    if (tabKey) openTabWithTarget(tabKey, target, view.ruleKey);
    setChoosingTabKey(null);
  };
  const close = () => {
    if (tabKey) closeTab(tabKey, view.ruleKey);
    setChoosingTabKey(null);
  };
  const remember = (urlPattern: string) => {
    if (view.target === null) return;
    addRule({
      id: randomUUID(),
      title: pageTitle(page.url, page.title),
      urlPattern,
      target: view.target,
      autoOpen: true,
    });
  };
  const forget = (id: string) => {
    // A sidebar the rule opened would close with it; keep it open as the user's own.
    if (tabKey && view.open && view.target) openTabWithTarget(tabKey, view.target, view.ruleKey);
    removeRule(id);
  };
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const startX = event.clientX;
    const startWidth = width;
    let latestWidth = startWidth;
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const onMove = (move: PointerEvent) => {
      latestWidth = clampCompanionWidth(startWidth - (move.clientX - startX));
      setDragWidth(latestWidth);
    };
    const onEnd = () => {
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onEnd);
      element.removeEventListener("pointercancel", onEnd);
      element.removeEventListener("lostpointercapture", onEnd);
      setDragWidth(null);
      if (latestWidth !== startWidth) setWidth(latestWidth);
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onEnd);
    element.addEventListener("pointercancel", onEnd);
    element.addEventListener("lostpointercapture", onEnd);
  };

  const body = (() => {
    const target = view.target;
    if (target === null || choosing) {
      return (
        <div className="flex size-full flex-col gap-1 overflow-y-auto p-3 text-sm">
          <p className="text-muted-foreground">
            <T>Choose a sidebar to overlay</T>
          </p>
          {available.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No companion sidebar panels are available.</T>
            </p>
          ) : (
            available.map((entry) => (
              <Button
                key={companionTargetKey(entry.target)}
                variant="outline"
                size="sm"
                type="button"
                className="justify-start"
                onClick={() => pick(entry.target)}
              >
                {entry.label}
              </Button>
            ))
          )}
        </div>
      );
    }
    return (
      <CompanionTargetView
        target={target}
        threadRef={threadRef}
        workspaceRoot={workspaceRoot}
        page={{ url: page.url, title: page.title, tabId: page.tabId }}
        visible={visible}
        onChangeTarget={() => setChoosingTabKey(tabKey)}
        onShowPage={swapped ? close : undefined}
      />
    );
  })();

  // Opening a ticket turns the list into a sidebar; a narrow panel gives the whole width to the ticket.
  const moveListBeside = (appTabKey: string) => {
    openTabWithTarget(appTabKey, JIRA_TARGET, view.ruleKey);
    if (narrow && narrowMode === "swap") closeTab(appTabKey, view.ruleKey);
  };
  const appPage =
    appPageTabKey === null ? null : (
      <CompanionTargetView
        target={JIRA_TARGET}
        threadRef={threadRef}
        workspaceRoot={workspaceRoot}
        page={{ url: page.url, title: page.title, tabId: page.tabId }}
        visible={visible}
        onChangeTarget={() => setChoosingTabKey(appPageTabKey)}
        onShowPage={() => moveListBeside(appPageTabKey)}
      />
    );

  return (
    <StreamedPageContext value={steerStreamedPage}>
      <div
        ref={observeContainer}
        data-companion-layout={layout}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1",
          layout === "split" ? "flex-col" : "flex-row",
        )}
      >
        <div
          data-companion-page
          // A covered page keeps its size, which a streamed one needs to connect, but not the focus.
          inert={swapped}
          className={cn(
            "flex min-h-0 min-w-0 flex-col",
            swapped ? "invisible absolute inset-0 z-0" : "flex-1",
          )}
        >
          <CompanionPageContext value={{ threadRef, tabId: props.tabId, open, appPage }}>
            {children(visible && !swapped, visible && swapped)}
          </CompanionPageContext>
        </div>
        {open ? (
          <>
            {layout === "wide" ? (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={gt`Resize companion sidebar`}
                className="w-1 shrink-0 cursor-col-resize touch-none select-none bg-border/40 hover:bg-border"
                onPointerDown={startResize}
              />
            ) : null}
            <aside
              data-companion-sidebar
              className={cn(
                "relative z-10 flex min-h-0 min-w-0 flex-col bg-background",
                layout === "wide" ? "shrink-0" : "flex-1",
                layout === "split" && "border-t",
              )}
              style={layout === "wide" ? { width: displayWidth } : undefined}
            >
              <CompanionHeader
                url={page.url}
                target={view.target}
                available={available}
                rules={rules}
                matchedRule={view.rule}
                narrow={narrow}
                narrowMode={narrowMode}
                onPick={pick}
                onRemember={remember}
                onForget={forget}
                onNarrowMode={setNarrowMode}
                onBackToPage={close}
                onClose={close}
              />
              <div className="min-h-0 flex-1">{body}</div>
            </aside>
          </>
        ) : null}
      </div>
    </StreamedPageContext>
  );
}
