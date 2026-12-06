import { use, type ComponentProps } from "react";

import { PreviewMoreMenu as UpstreamPreviewMoreMenu } from "~/components/preview/PreviewMoreMenu";

import { BookmarkStarButton } from "~/browser/bookmarks/BookmarkStarButton.cn";

import { BrowserCompanionToggle } from "./BrowserCompanionToggle.cn";
import { CompanionPageContext } from "./companionPageContext.cn";

export type { PreviewMoreMenuActions } from "~/components/preview/PreviewMoreMenu";

/** The preview toolbar's trailing menu, with bookmark star and companion sidebar toggles to its left. */
export function PreviewMoreMenu(props: ComponentProps<typeof UpstreamPreviewMoreMenu>) {
  const page = use(CompanionPageContext);
  return (
    <>
      {page ? <BookmarkStarButton threadRef={page.threadRef} tabId={page.tabId} /> : null}
      {page ? <BrowserCompanionToggle threadRef={page.threadRef} tabId={page.tabId} /> : null}
      <UpstreamPreviewMoreMenu {...props} />
    </>
  );
}
