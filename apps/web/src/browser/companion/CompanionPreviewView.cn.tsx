import type { ComponentProps } from "react";

import { PreviewView as UpstreamPreviewView } from "~/components/preview/PreviewView";

import { BrowserCompanionShell } from "./BrowserCompanionShell.cn";

/** The browser panel's page with the companion sidebar beside it; takes the place of the plain preview view. */
export function PreviewView(props: ComponentProps<typeof UpstreamPreviewView>) {
  const { threadRef, tabId, visible } = props;
  return (
    <BrowserCompanionShell threadRef={threadRef} tabId={tabId} visible={visible}>
      {(pageVisible, covered) => (
        <UpstreamPreviewView {...props} visible={pageVisible} covered={covered} />
      )}
    </BrowserCompanionShell>
  );
}
