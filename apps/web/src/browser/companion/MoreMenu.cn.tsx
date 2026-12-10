import { use, type ComponentProps } from "react";

import { PreviewMoreMenu as UpstreamPreviewMoreMenu } from "~/components/preview/PreviewMoreMenu";

import { BookmarkStarButton } from "~/browser/bookmarks/BookmarkStarButton.cn";
import { BrowserBookmarksMenu } from "~/browser/bookmarks/BrowserBookmarksMenu.cn";
import { BrowserExtensionsMenu } from "~/browser/extensions/BrowserExtensionsMenu.cn";
import { isPseudoPanelRef } from "~/browser/mode/browserMode.logic.cn";
import { BrowserQuoteMenu } from "~/browser/quote/BrowserQuoteMenu.cn";

import { BrowserCompanionToggle } from "./BrowserCompanionToggle.cn";
import { CompanionPageContext } from "./companionPageContext.cn";

export type { PreviewMoreMenuActions } from "~/components/preview/PreviewMoreMenu";

/** The preview toolbar's trailing menu, with bookmarks, star, AI and companion toggles to its left. */
export function PreviewMoreMenu(props: ComponentProps<typeof UpstreamPreviewMoreMenu>) {
  const page = use(CompanionPageContext);
  return (
    <>
      {page && !isPseudoPanelRef(page.threadRef) ? (
        <BrowserBookmarksMenu threadRef={page.threadRef} />
      ) : null}
      {page ? <BookmarkStarButton threadRef={page.threadRef} tabId={page.tabId} /> : null}
      {page ? <BrowserQuoteMenu threadRef={page.threadRef} tabId={page.tabId} /> : null}
      {page ? <BrowserExtensionsMenu threadRef={page.threadRef} tabId={page.tabId} /> : null}
      {page ? <BrowserCompanionToggle threadRef={page.threadRef} tabId={page.tabId} /> : null}
      <UpstreamPreviewMoreMenu {...props} />
    </>
  );
}
