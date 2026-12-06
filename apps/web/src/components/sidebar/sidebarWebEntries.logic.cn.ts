import type { WebAppItem } from "~/pluginHost/rail/rail.logic";
import type { ThreadPreviewState } from "~/previewStateStore";

/** A page the sidebar's bottom row opens in the current thread's T3 browser. */
export interface SidebarWebEntry {
  /** Same shape as a rail web app, so moving an entry to the rail needs no conversion. */
  readonly app: WebAppItem;
  /** An open tab on one of these hosts, or a subdomain, is switched to instead of opening another. */
  readonly hosts: ReadonlyArray<string>;
}

export const X_WEB_ENTRY: SidebarWebEntry = {
  app: { _tag: "web", id: "cn-x", title: "X", url: "https://x.com/home" },
  hosts: ["x.com", "twitter.com"],
};

export const SIDEBAR_WEB_ENTRIES: ReadonlyArray<SidebarWebEntry> = [X_WEB_ENTRY];

/** `remote`: this thread's tabs stream from its environment's headless server browser. */
export type SidebarWebEntryState = "no-thread" | "remote" | "ready";

/**
 * Mirrors `previewRuntimeFor`: the desktop's own environment hands its tabs to the desktop to draw,
 * and another one loads here only without a server browser or through its loopback tunnel.
 */
export const loadsOnThisComputer = (input: {
  readonly isPrimaryEnvironment: boolean;
  readonly serverBrowser: boolean;
  readonly desktopLoadsLoopback: boolean;
}): boolean => input.isPrimaryEnvironment || !input.serverBrowser || input.desktopLoadsLoopback;

function onHosts(url: string, hosts: ReadonlyArray<string>): boolean {
  if (!URL.canParse(url)) return false;
  const hostname = new URL(url).hostname.toLowerCase();
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

/** The open tab showing the entry's site, the active one first; the desktop's live page wins over the last snapshot. */
export function findEntryTab(
  preview: Pick<ThreadPreviewState, "sessions" | "desktopByTabId" | "activeTabId">,
  entry: SidebarWebEntry,
): string | null {
  const pageUrl = (tabId: string) => {
    for (const status of [
      preview.desktopByTabId[tabId]?.navStatus,
      preview.sessions[tabId]?.navStatus,
    ]) {
      if (status !== undefined && status._tag !== "Idle") return status.url;
    }
    return null;
  };
  const tabIds = Object.keys(preview.sessions);
  const ordered =
    preview.activeTabId !== null && tabIds.includes(preview.activeTabId)
      ? [preview.activeTabId, ...tabIds.filter((tabId) => tabId !== preview.activeTabId)]
      : tabIds;
  return (
    ordered.find((tabId) => {
      const url = pageUrl(tabId);
      return url !== null && onHosts(url, entry.hosts);
    }) ?? null
  );
}
