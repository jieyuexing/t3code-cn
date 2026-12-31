import * as Schema from "effect/Schema";
import {
  squashAtomCommandFailure,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { isBrowserWorkspaceRef } from "./workspace/browserWorkspaceOwner.cn";
import { canOperateBrowserWorkspace } from "./workspace/browserWorkspace.cn";
import { canOpenLinksInApp } from "./browserLinkTarget";
import {
  isBrowserSettingsReadError,
  openUrlInPreview,
  type OpenPreviewMutation,
} from "./openFileInPreview";
import { recordVisitForThread } from "../browserHistoryStore";
import { readThreadPreviewState } from "../previewStateStore";
import { rightPanelHostRef } from "../rightPanelStore";

export class BrowserTabError extends Schema.TaggedError<BrowserTabError>()("BrowserTabError", {
  code: Schema.Literals(["cancelled", "call-failed"]),
  message: Schema.String,
}) {}

/**
 * Opens a page as a tab of the thread's T3 browser.
 * A foreground open returns the id of the tab now showing.
 */
export async function openBrowserTab<E>(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly url: string;
  readonly profileId?: string;
  readonly background: boolean;
  readonly openPreview: OpenPreviewMutation<E>;
}): Promise<string | null> {
  const { threadRef, url, profileId, background, openPreview } = input;
  if (
    threadRef === null ||
    !(isBrowserWorkspaceRef(threadRef)
      ? canOperateBrowserWorkspace(threadRef)
      : canOpenLinksInApp(threadRef))
  ) {
    throw new BrowserTabError({
      code: "call-failed",
      message: "The browser is unavailable in this thread.",
    });
  }
  const result = await openUrlInPreview({
    threadRef,
    url,
    openPreview,
    background,
    ...(profileId === undefined ? {} : { profileId }),
  });
  if (result._tag !== "Success") {
    const error = squashAtomCommandFailure(result);
    throw new BrowserTabError({
      code: isAtomCommandInterrupted(result) ? "cancelled" : "call-failed",
      message: isBrowserSettingsReadError(error)
        ? "The saved browser settings could not be loaded."
        : error instanceof Error
          ? error.message
          : "The browser could not open the page.",
    });
  }
  if (!isBrowserWorkspaceRef(threadRef)) recordVisitForThread(threadRef, url);
  return background ? null : readThreadPreviewState(rightPanelHostRef(threadRef)).activeTabId;
}
