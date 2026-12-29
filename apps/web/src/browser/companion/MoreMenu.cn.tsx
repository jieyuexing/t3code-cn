import { T } from "gt-react";
import { use, type ComponentProps } from "react";

import { PreviewMoreMenu as UpstreamPreviewMoreMenu } from "~/components/preview/PreviewMoreMenu";

import { BookmarkStarButton } from "~/browser/bookmarks/BookmarkStarButton.cn";
import { BrowserBookmarksMenu } from "~/browser/bookmarks/BrowserBookmarksMenu.cn";
import { BrowserExtensionsMenu } from "~/browser/extensions/BrowserExtensionsMenu.cn";
import { isPseudoPanelRef } from "~/browser/mode/browserMode.logic.cn";
import { BrowserPinButton } from "~/browser/pin/BrowserPinButton.cn";
import { BrowserExcerpts } from "~/browser/quote/BrowserExcerpts.cn";
import { BrowserQuoteMenu } from "~/browser/quote/BrowserQuoteMenu.cn";

import {
  BrowserToolbarCustomizeDialog,
  BrowserToolbarItem,
} from "~/browser/toolbar/BrowserToolbar.cn";
import { useBrowserToolbarStore } from "~/browser/toolbar/browserToolbarStore.cn";
import { MenuItem, MenuSeparator } from "~/components/ui/menu";

import { BrowserCompanionToggle } from "./BrowserCompanionToggle.cn";
import { CompanionPageContext } from "./companionPageContext.cn";

export type { PreviewMoreMenuActions } from "~/components/preview/PreviewMoreMenu";

/** The preview toolbar's trailing menu, with customizable bookmarks, star, AI, extensions and companion toggles. */
export function PreviewMoreMenu(props: ComponentProps<typeof UpstreamPreviewMoreMenu>) {
  const page = use(CompanionPageContext);
  const setCustomizeOpen = useBrowserToolbarStore((state) => state.setCustomizeOpen);
  return (
    <>
      {page && !isPseudoPanelRef(page.threadRef) ? (
        <BrowserBookmarksMenu threadRef={page.threadRef} />
      ) : null}
      {page ? (
        <BrowserToolbarItem id="star">
          <BookmarkStarButton threadRef={page.threadRef} tabId={page.tabId} />
        </BrowserToolbarItem>
      ) : null}
      {page ? (
        <BrowserToolbarItem id="ai">
          <BrowserQuoteMenu threadRef={page.threadRef} tabId={page.tabId} />
        </BrowserToolbarItem>
      ) : null}
      {page ? <BrowserExcerpts threadRef={page.threadRef} tabId={page.tabId} /> : null}
      {page ? (
        <BrowserToolbarItem id="extensions">
          <BrowserExtensionsMenu threadRef={page.threadRef} tabId={page.tabId} />
        </BrowserToolbarItem>
      ) : null}
      {page ? (
        <BrowserToolbarItem id="companion">
          <BrowserCompanionToggle threadRef={page.threadRef} tabId={page.tabId} />
        </BrowserToolbarItem>
      ) : null}
      {page && !isPseudoPanelRef(page.threadRef) ? (
        <span className="inline-flex shrink-0 items-center" style={{ order: 998 }}>
          <BrowserPinButton threadRef={page.threadRef} tabId={page.tabId} />
        </span>
      ) : null}
      <span className="inline-flex shrink-0 items-center" style={{ order: 999 }}>
        <UpstreamPreviewMoreMenu
          {...props}
          extraItems={
            <>
              <MenuSeparator />
              <MenuItem
                data-browser-toolbar-customize-trigger
                onClick={() => setCustomizeOpen(true)}
              >
                <T>Customize toolbar…</T>
              </MenuItem>
            </>
          }
        />
      </span>
      <BrowserToolbarCustomizeDialog />
    </>
  );
}
