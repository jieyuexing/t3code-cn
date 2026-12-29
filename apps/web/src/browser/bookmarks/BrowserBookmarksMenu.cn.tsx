import { useGT, T } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { BookmarkIcon, PlusIcon } from "lucide-react";
import { useEffect } from "react";

import { getBrowserDefaults } from "~/browser/browserDefaults";
import { addBrowserSurface } from "~/components/preview/addBrowserSurface";
import { dockFloatingPreviewInPanel } from "~/components/preview/agentOpenedPreviews";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { openBrowserTab } from "~/browser/browserTab";
import { readThreadPreviewState, setActivePreviewTab } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { BookmarkProfileTag } from "~/browser/profiles/BookmarkProfileTag.cn";
import { BrowserToolbarItem } from "~/browser/toolbar/BrowserToolbar.cn";

import { findBookmarkTab, type BrowserBookmark } from "./bookmarkLogic.cn";
import { BookmarkSiteIcon } from "./BookmarkSiteIcon.cn";
import { useBrowserBookmarksStore } from "./bookmarksStore.cn";

/**
 * The browser toolbar's one-click new tab and bookmark list: each bookmark switches to its open
 * tab or opens one, so X and the rest stay a click away while a page is showing.
 */
export function BrowserBookmarksMenu(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { threadRef } = props;
  const items = useBrowserBookmarksStore((state) => state.items);
  const ensureLoaded = useBrowserBookmarksStore((state) => state.ensureLoaded);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads shared browser bookmarks for this menu
  useEffect(() => {
    void ensureLoaded(threadRef.environmentId);
  }, [ensureLoaded, threadRef.environmentId]);

  const failed = (description?: string) =>
    toastManager.add({
      type: "error",
      title: gt`Could not open page`,
      ...(description ? { description } : {}),
    });

  const openNewTab = () => {
    void addBrowserSurface({ threadRef, openPreview }).then((result) => {
      if (result._tag === "Failure") failed();
    });
  };

  const openBookmark = (bookmark: BrowserBookmark) => {
    const tabId = findBookmarkTab(
      readThreadPreviewState(threadRef),
      bookmark,
      getBrowserDefaults().profileId,
    );
    if (tabId !== null) {
      setActivePreviewTab(threadRef, tabId);
      useRightPanelStore.getState().openBrowser(threadRef, tabId);
      dockFloatingPreviewInPanel(threadRef);
      return;
    }
    void openBrowserTab({
      threadRef,
      url: bookmark.url,
      ...(bookmark.profileId === undefined ? {} : { profileId: bookmark.profileId }),
      background: false,
      openPreview,
    }).catch((error: unknown) => failed(error instanceof Error ? error.message : undefined));
  };

  return (
    <>
      <BrowserToolbarItem id="new-tab">
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label={gt`New browser tab`}
              data-browser-new-tab
              onClick={openNewTab}
            />
          }
          label={gt`New browser tab`}
        >
          <PlusIcon />
        </SharedTooltipTrigger>
      </BrowserToolbarItem>
      <BrowserToolbarItem id="bookmarks">
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    aria-label={gt`Bookmarks`}
                    data-browser-bookmarks-trigger
                  />
                }
              />
            }
            label={gt`Bookmarks`}
          >
            <BookmarkIcon />
          </SharedTooltipTrigger>
          <MenuPopup align="end" sideOffset={6}>
            {items.length === 0 ? (
              <MenuItem disabled>
                <T>No bookmarks. Add one from a new tab.</T>
              </MenuItem>
            ) : null}
            {items.map((bookmark) => (
              <MenuItem
                key={bookmark.id}
                data-browser-bookmark-item={bookmark.id}
                onClick={() => openBookmark(bookmark)}
              >
                <BookmarkSiteIcon bookmark={bookmark} />
                <span className="truncate">{bookmark.title}</span>
                <BookmarkProfileTag profileId={bookmark.profileId} />
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </BrowserToolbarItem>
    </>
  );
}
