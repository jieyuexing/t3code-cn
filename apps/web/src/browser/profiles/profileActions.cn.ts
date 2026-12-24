import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { OpenPreviewMutation } from "~/browser/openFileInPreview";
import { closePreviewSession } from "~/components/preview/closePreviewSession";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

type ClosePreview<E> = Parameters<typeof closePreviewSession<E>>[0]["closePreview"];

/**
 * Opens the source tab's page in another profile, right after the source tab. Not built on
 * `addBrowserSurface({ duplicateFrom })`, whose source profile would override the one asked for.
 */
export async function openPageInProfile<E, C>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly source: PreviewSessionSnapshot;
  readonly url: string;
  readonly profileId: string;
  /** Closes the source tab once the new one is open, to swap the account in place. */
  readonly replace?: { readonly closePreview: ClosePreview<C> };
}): Promise<boolean> {
  const { threadRef, source } = input;
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef,
    ...(input.url === "" ? {} : { url: input.url }),
    profileId: input.profileId,
    ...(source.viewport === undefined ? {} : { viewport: source.viewport }),
    ...(source.zoomFactor === undefined ? {} : { zoomFactor: source.zoomFactor }),
    ...(source.colorScheme === undefined ? {} : { colorScheme: source.colorScheme }),
    runtime: source.runtime ?? "desktop",
  });
  if (result._tag === "Failure") return false;
  const panels = useRightPanelStore.getState();
  panels.openBrowser(threadRef, result.value.tabId);
  const { surfaces } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  const sourceIndex = surfaces.findIndex(
    (surface) => surface.kind === "preview" && surface.resourceId === source.tabId,
  );
  const opened = surfaces.find(
    (surface) => surface.kind === "preview" && surface.resourceId === result.value.tabId,
  );
  if (sourceIndex >= 0 && opened) panels.moveSurface(threadRef, opened.id, sourceIndex + 1);
  if (input.replace) {
    await closePreviewSession({
      closePreview: input.replace.closePreview,
      snapshot: source,
      tabId: source.tabId,
      threadRef,
    });
  }
  return true;
}
