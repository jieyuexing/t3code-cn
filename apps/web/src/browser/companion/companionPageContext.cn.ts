import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext } from "react";

/** Tells fork controls rendered inside the preview view which thread, tab and sidebar visibility they belong to. */
export const CompanionPageContext = createContext<{
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
  readonly open?: boolean;
} | null>(null);
