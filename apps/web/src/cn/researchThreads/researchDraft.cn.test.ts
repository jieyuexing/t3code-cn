import { mSource } from "gt-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { COMPOSER_CONTEXT_MAX_RECORDS } from "@t3tools/contracts/composerContext";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { droppedThreadContextRecord } from "../../components/chat/threadContextDrop.logic";
import { useComposerDraftStore } from "../../composerDraftStore";
import { resolveResearchCopy } from "./copy.cn";
import { draftResearchBrief, draftResearchSummary } from "./researchDraft.cn";

const HERE = EnvironmentId.make("machine-a");
const THERE = EnvironmentId.make("machine-b");
const source = (environmentId: EnvironmentId, id: string, title: string) => ({
  ref: scopeThreadRef(environmentId, ThreadId.make(id)),
  title,
  running: false,
});
const store = () => useComposerDraftStore.getState();
const draftOf = (id: string) => {
  const target = scopeThreadRef(HERE, ThreadId.make(id));
  return { target, draft: () => store().getComposerDraft(target)! };
};
const brief = { requests: ["先定存储"], answer: "用 SQLite" };

describe("draftResearchSummary", () => {
  it("points at this machine's thread when the draft holds the same id from another one", () => {
    const { target, draft } = draftOf("collision");
    draftResearchSummary(
      target,
      [source(THERE, "same", "另一台")],
      resolveResearchCopy(mSource, "zh"),
    );
    store().setPrompt(target, `${draft().prompt}\n\n先看上面那条`);
    draftResearchSummary(
      target,
      [source(HERE, "same", "本机")],
      resolveResearchCopy(mSource, "zh"),
    );

    const { prompt, threadContexts } = draft();
    expect(threadContexts.map(({ environmentId, title }) => [environmentId, title])).toEqual([
      [THERE, "另一台"],
      [HERE, "本机"],
    ]);
    const sent = projectComposerContextForProvider({ text: prompt, records: threadContexts });
    const reads = [...sent.matchAll(/environmentId: (\S+)/g)].map(([, id]) => id);
    expect(new Set(reads)).toEqual(new Set([THERE, HERE]));
    for (const record of threadContexts) expect(prompt).toContain(record.contextId);
  });

  it("keeps its thread when the same id from another machine is attached by hand after it", () => {
    const { target, draft } = draftOf("collision-reversed");
    draftResearchSummary(
      target,
      [source(HERE, "same", "本机")],
      resolveResearchCopy(mSource, "zh"),
    );
    const before = draft();
    const drop = (environmentId: EnvironmentId) =>
      droppedThreadContextRecord(
        { ...source(environmentId, "same", "").ref, title: "另一台" },
        null,
        draft().threadContexts,
      )!;
    store().addThreadContexts(target, [drop(THERE)]);

    const { prompt, threadContexts } = draft();
    expect(threadContexts.map(({ environmentId }) => environmentId)).toEqual([HERE, THERE]);
    expect(threadContexts[0]).toEqual(before.threadContexts[0]);
    const sent = projectComposerContextForProvider({ text: prompt, records: threadContexts });
    for (const { environmentId, contextId } of threadContexts) {
      expect(prompt.split(contextId)).toHaveLength(2);
      expect(sent).toContain(environmentId);
    }
    expect(drop(THERE).contextId).toBe(threadContexts[1]!.contextId);
  });

  it("changes nothing when the message cannot hold every reference", () => {
    const { target, draft } = draftOf("full");
    const many = Array.from({ length: COMPOSER_CONTEXT_MAX_RECORDS }, (_, index) =>
      source(HERE, `line-${index}`, `${index}`),
    );
    expect(draftResearchSummary(target, many, resolveResearchCopy(mSource, "zh"))).toBe(true);
    const before = draft();
    const extra = [source(HERE, "one-more", "多出来的")];
    expect(draftResearchSummary(target, extra, resolveResearchCopy(mSource, "zh"))).toBe(false);
    expect(draft()).toEqual(before);
  });

  it("keeps the draft untouched in front, and asks for the same summary once", () => {
    const { target, draft } = draftOf("append");
    const written = "- 列表\n  - 写到一半  ";
    store().setPrompt(target, written);
    const sources = [source(HERE, "one", "一"), source(HERE, "two", "二")];
    draftResearchSummary(target, sources, resolveResearchCopy(mSource, "zh"));
    const { prompt } = draft();
    expect(prompt.startsWith(`${written}\n\n`)).toBe(true);
    draftResearchSummary(target, sources, resolveResearchCopy(mSource, "zh"));
    expect(draft().prompt).toBe(prompt);
    expect(draft().threadContexts).toHaveLength(2);
  });
});

describe("draftResearchBrief", () => {
  it("never replaces what the user typed while the thread was still being linked", () => {
    const { target, draft } = draftOf("brief");
    store().setPrompt(target, "我已经开始写了");
    draftResearchBrief(
      target,
      source(HERE, "origin", "主线"),
      brief,
      resolveResearchCopy(mSource, "zh"),
    );
    expect(draft().prompt.startsWith("我已经开始写了\n\n")).toBe(true);
    expect(draft().prompt).toContain("用 SQLite");
  });
});
