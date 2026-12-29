import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext, type ReactNode, type RefObject } from "react";

/** Tells fork controls rendered inside the preview view which thread, tab and sidebar visibility they belong to. */
export const CompanionPageContext = createContext<{
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
  readonly open?: boolean;
  /** An app T3 draws as this blank tab's own content, in place of the start page. */
  readonly appPage?: ReactNode;
} | null>(null);

/** Loads a URL in the streamed tab on screen; false when this viewer may not steer it. */
export type SteerStreamedPage = (url: string) => Promise<boolean>;

/** Filled by the preview view, so app content drawn in or beside its page can navigate it. */
export const StreamedPageContext = createContext<RefObject<SteerStreamedPage | null> | null>(null);
