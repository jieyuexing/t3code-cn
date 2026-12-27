import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import { randomUUID } from "~/lib/utils";

/** `add` 给主会话选研究线，`attach` 给会话选主会话，`summary` 选要汇总的研究线。 */
export interface ResearchDialogRequest {
  readonly kind: "add" | "attach" | "summary";
  readonly threadRef: ScopedThreadRef;
  readonly key: string;
}

export const useResearchDialog = create<{ request: ResearchDialogRequest | null }>(() => ({
  request: null,
}));

export function openResearchDialog(request: Omit<ResearchDialogRequest, "key">) {
  useResearchDialog.setState({ request: { ...request, key: randomUUID() } });
}

export function closeResearchDialog(request: ResearchDialogRequest) {
  if (useResearchDialog.getState().request === request) {
    useResearchDialog.setState({ request: null });
  }
}
