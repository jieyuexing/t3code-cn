import { findBookmarkTab, type BrowserBookmark } from "~/browser/bookmarks/bookmarkLogic.cn";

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

export const selectPinnedSidebarBookmarks = (
  bookmarks: ReadonlyArray<BrowserBookmark>,
): ReadonlyArray<BrowserBookmark> => bookmarks.filter((bookmark) => bookmark.pinToSidebar === true);

export { findBookmarkTab };
