import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

export const useThreadTagsDialogRequest = create<{ threadRef: ScopedThreadRef | null }>(() => ({
  threadRef: null,
}));

export function openThreadTagsDialog(threadRef: ScopedThreadRef) {
  useThreadTagsDialogRequest.setState({ threadRef });
}
