import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadContextRecordForDraft } from "@t3tools/shared/composerContextReferences";

import { randomUUID } from "~/lib/utils";

export type ThreadContextDropRef = ScopedThreadRef & { readonly title?: string };

export function droppedThreadContextRecord(
  ref: ThreadContextDropRef,
  shell: { readonly title: string } | null,
  existing: ReadonlyArray<ThreadContextRecord>,
) {
  const title = ref.title ?? shell?.title;
  return title === undefined ? null : threadContextRecordForDraft(ref, title, existing, randomUUID);
}
