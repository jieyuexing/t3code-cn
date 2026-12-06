import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ComponentType } from "react";

import { useDesktopLoadsLoopback } from "~/browser/previewRuntime";
import { dockFloatingPreviewInPanel } from "~/components/preview/agentOpenedPreviews";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { openBrowserTab } from "~/pluginHost/browserTab";
import {
  isPreviewSupportedInRuntime,
  readThreadPreviewState,
  setActivePreviewTab,
} from "~/previewStateStore";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useAtomCommand } from "~/state/use-atom-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import {
  findEntryTab,
  loadsOnThisComputer,
  SIDEBAR_WEB_ENTRIES,
  X_WEB_ENTRY,
  type SidebarWebEntry,
  type SidebarWebEntryState,
} from "./sidebarWebEntries.logic.cn";

/** The X logo from Simple Icons (CC0), the same mark as the Android X panel. */
function XLogo() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" className="size-3.5">
      <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
    </svg>
  );
}

const ENTRY_ICONS: Readonly<Record<string, ComponentType>> = {
  [X_WEB_ENTRY.app.id]: XLogo,
};

function EntryButton(props: {
  readonly entry: SidebarWebEntry;
  readonly state: SidebarWebEntryState;
  readonly onClick?: () => void;
}) {
  const gt = useGT();
  const site = props.entry.app.title;
  const label = gt`Open ${{ site }} in the browser`;
  const Icon = ENTRY_ICONS[props.entry.app.id] ?? XLogo;
  if (props.state === "ready") {
    return (
      <SidebarMenuItem className="shrink-0">
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton aria-label={label} onClick={props.onClick} size="icon">
              <Icon />
            </SidebarMenuButton>
          }
          label={label}
        />
      </SidebarMenuItem>
    );
  }
  // A disabled button gets no tooltip, so the reason hangs on a wrapper.
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={<span className="inline-flex" />}
        label={
          props.state === "no-thread"
            ? gt`Open a thread first to use ${{ site }}`
            : gt`${{ site }} opens only in this computer's browser; this thread's browser runs on its server`
        }
      >
        <SidebarMenuButton aria-label={label} disabled size="icon">
          <Icon />
        </SidebarMenuButton>
      </SharedTooltipTrigger>
    </SidebarMenuItem>
  );
}

function ThreadWebEntries(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: () => void;
}) {
  const { threadRef } = props;
  const gt = useGT();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const serverBrowser = useEnvironmentSupportsServerBrowser(threadRef.environmentId);
  const desktopLoadsLoopback = useDesktopLoadsLoopback(threadRef.environmentId);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const state = loadsOnThisComputer({
    isPrimaryEnvironment: threadRef.environmentId === primaryEnvironmentId,
    serverBrowser,
    desktopLoadsLoopback,
  })
    ? "ready"
    : "remote";

  const open = (entry: SidebarWebEntry) => {
    props.onOpen();
    const hostRef = rightPanelHostRef(threadRef);
    const tabId = findEntryTab(readThreadPreviewState(hostRef), entry);
    if (tabId !== null) {
      setActivePreviewTab(hostRef, tabId);
      useRightPanelStore.getState().openBrowser(hostRef, tabId);
      dockFloatingPreviewInPanel(hostRef);
      return;
    }
    const site = entry.app.title;
    void openBrowserTab({ threadRef, url: entry.app.url, background: false, openPreview }).catch(
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not open ${{ site }}`,
          description: error instanceof Error ? error.message : undefined,
        }),
    );
  };

  return SIDEBAR_WEB_ENTRIES.map((entry) => (
    <EntryButton key={entry.app.id} entry={entry} state={state} onClick={() => open(entry)} />
  ));
}

/** A new-thread draft has its own browser too, as the app rail shows. */
function useRouteThreadOrDraftRef(): ScopedThreadRef | null {
  const routeTarget = useThreadRouteTarget();
  const draft = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  if (routeTarget?.kind === "server") return routeTarget.threadRef;
  return draft === null ? null : { environmentId: draft.environmentId, threadId: draft.threadId };
}

/**
 * Web pages in the sidebar's bottom row, opened as a tab of the current thread's browser. Only the
 * desktop app shows them: elsewhere every tab streams from a headless server browser.
 */
export function SidebarWebEntries(props: { readonly onOpen: () => void }) {
  const threadRef = useRouteThreadOrDraftRef();
  if (!isPreviewSupportedInRuntime()) return null;
  if (threadRef === null) {
    return SIDEBAR_WEB_ENTRIES.map((entry) => (
      <EntryButton key={entry.app.id} entry={entry} state="no-thread" />
    ));
  }
  return <ThreadWebEntries threadRef={threadRef} onOpen={props.onOpen} />;
}
