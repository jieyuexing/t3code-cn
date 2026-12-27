import type { ResearchBrief } from "@t3tools/client-runtime/state/research-threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import {
  formatComposerContextReference,
  threadContextRecordForDraft,
} from "@t3tools/shared/composerContextReferences";

import { useComposerDraftStore } from "../../composerDraftStore";
import { randomUUID } from "../../lib/utils";
import type { ResearchCopy } from "./copy.cn";
import { threadContextsFit } from "./threadReferences.cn";

export interface ResearchSource {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly running: boolean;
}

/**
 * 接在已有草稿后面，原文一个字符都不动；同样的内容已经在草稿里时不重复加。
 * 引用和正文一起写入：先登记引用，正文里的链接才认得出是哪条会话。引用放不下时返回 false，草稿不变。
 */
function appendToDraft(
  target: ScopedThreadRef,
  sources: readonly Pick<ResearchSource, "ref" | "title">[],
  compose: (references: readonly string[]) => string,
): boolean {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(target);
  const known: ThreadContextRecord[] = [...(draft?.threadContexts ?? [])];
  const records = sources.map(({ ref, title }) => {
    const record = threadContextRecordForDraft(ref, title, known, randomUUID);
    known.push(record);
    return record;
  });
  const block = compose(records.map(formatComposerContextReference));
  const prompt = draft?.prompt ?? "";
  if (prompt.includes(block)) return true;
  if (!threadContextsFit(draft, records)) return false;
  store.addThreadContexts(target, records, { appendReference: false });
  const gap = prompt === "" || prompt.endsWith("\n\n") ? "" : prompt.endsWith("\n") ? "\n" : "\n\n";
  store.setPrompt(target, `${prompt}${gap}${block}`);
  return true;
}

/** 新研究子会话的首条草稿，只摘录原文，由用户改完再发。用户可能已经打开它开始写了。 */
export function draftResearchBrief(
  target: ScopedThreadRef,
  main: Pick<ResearchSource, "ref" | "title">,
  brief: ResearchBrief,
  copy: ResearchCopy,
) {
  return appendToDraft(target, [main], ([reference]) =>
    copy.briefPrompt({ main: reference!, ...brief }),
  );
}

export function draftResearchSummary(
  main: ScopedThreadRef,
  sources: readonly ResearchSource[],
  copy: ResearchCopy,
) {
  return appendToDraft(main, sources, (references) =>
    copy.summaryPrompt(
      sources.map(({ running }, index) => ({ reference: references[index]!, running })),
    ),
  );
}
