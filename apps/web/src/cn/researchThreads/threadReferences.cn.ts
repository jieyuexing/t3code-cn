import { COMPOSER_CONTEXT_MAX_RECORDS } from "@t3tools/contracts/composerContext";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";

import { referencedThreadContexts } from "~/components/chat/composerSend.logic";
import type { ComposerThreadDraftState } from "~/composerDraftStore";

/** 一条消息的引用超过上限时服务端整条不收，所以要在写进草稿之前就挡住。 */
export function threadContextsFit(
  draft: ComposerThreadDraftState | null | undefined,
  added: readonly ThreadContextRecord[],
): boolean {
  const threads = new Set(added.map((record) => record.contextId));
  if (!draft) return threads.size <= COMPOSER_CONTEXT_MAX_RECORDS;
  for (const record of referencedThreadContexts(draft)) threads.add(record.contextId);
  const others =
    draft.images.length +
    draft.files.length +
    draft.terminalContexts.length +
    draft.previewAnnotations.length +
    draft.reviewComments.length +
    draft.environmentContexts.length +
    (draft.replyTo ? 1 : 0);
  return threads.size + others <= COMPOSER_CONTEXT_MAX_RECORDS;
}
