import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { buildQuoteContext, type BrowserAiPreset, type PageQuote } from "./browserQuote.cn";

export type QuoteTarget =
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "new"; readonly environmentId: EnvironmentId; readonly projectId: ProjectId };

/** 引文写进目标会话的输入框末尾，预置指令接在后面；只写草稿，从不发送。 */
export async function deliverQuoteToDraft(
  quote: PageQuote,
  preset: BrowserAiPreset | null,
  target: QuoteTarget,
): Promise<string> {
  await waitForComposerDraftsLoaded();
  const draftKey =
    target.kind === "thread"
      ? scopedThreadKey(target.environmentId, target.threadId)
      : createNewTaskDraft({ environmentId: target.environmentId, projectId: target.projectId });
  const record = buildQuoteContext(quote, uuidv4());
  const draft = getComposerDraftSnapshot(draftKey);
  const separator = draft.text.length > 0 && !draft.text.endsWith("\n") ? "\n" : "";
  const inserted = insertComposerDraftContext(
    draftKey,
    {
      text: `${separator}${formatComposerContextReference(record)}\n`,
      context: { version: 1, records: [record] },
    },
    { text: draft.text, start: draft.text.length, end: draft.text.length },
  );
  if (!inserted) throw new Error("这个会话的输入框里引用太多了，先删掉一些再试。");
  if (preset !== null) {
    setComposerDraftText(draftKey, `${getComposerDraftSnapshot(draftKey).text}${preset.prompt}`);
  }
  return draftKey;
}
