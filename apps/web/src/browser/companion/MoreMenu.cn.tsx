import { use, type ComponentProps } from "react";

import { PreviewMoreMenu as UpstreamPreviewMoreMenu } from "~/components/preview/PreviewMoreMenu";

import { BrowserCompanionToggle } from "./BrowserCompanionToggle.cn";
import { CompanionPageContext } from "./companionPageContext.cn";

export type { PreviewMoreMenuActions } from "~/components/preview/PreviewMoreMenu";

/** The preview toolbar's trailing menu, with the companion sidebar toggle to its left. */
export function PreviewMoreMenu(props: ComponentProps<typeof UpstreamPreviewMoreMenu>) {
  const page = use(CompanionPageContext);
  return (
    <>
      {page ? <BrowserCompanionToggle threadRef={page.threadRef} tabId={page.tabId} /> : null}
      <UpstreamPreviewMoreMenu {...props} />
    </>
  );
}
