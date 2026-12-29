import { mSource } from "gt-react";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isQuoteComment } from "@t3tools/shared/composerQuote";
import { describe, expect, it } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  buildQuoteTargetGroups,
  deliverQuoteToThread,
  type QuoteTargetShellInput,
} from "./quoteDelivery.cn";
import type { ExtractedPageQuote } from "./types.cn";

const ENV_ID = EnvironmentId.make("env-quote-test");
const PROJ_ALPHA = ProjectId.make("proj-alpha");
const PROJ_BETA = ProjectId.make("proj-beta");

function makeShell(
  overrides: Partial<Omit<QuoteTargetShellInput, "id">> & { readonly id: string },
): QuoteTargetShellInput {
  const threadId = ThreadId.make(overrides.id);
  return {
    environmentId: ENV_ID,
    id: threadId,
    projectId: overrides.projectId ?? PROJ_ALPHA,
    title: overrides.title ?? `Thread ${overrides.id}`,
    lineage: overrides.lineage ?? {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
      sideChat: false,
      workflowStep: false,
    },
    archivedAt: overrides.archivedAt ?? null,
    deletedAt: overrides.deletedAt ?? null,
    settledOverride: overrides.settledOverride ?? null,
    settledAt: overrides.settledAt ?? null,
    snoozedUntil: overrides.snoozedUntil ?? null,
    snoozedAt: overrides.snoozedAt ?? null,
    pinnedAt: overrides.pinnedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-12-01T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-01T10:00:00.000Z",
    latestUserMessageAt: overrides.latestUserMessageAt ?? null,
    hasActionableProposedPlan: overrides.hasActionableProposedPlan ?? false,
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    pendingSubagentRequest: overrides.pendingSubagentRequest ?? null,
    pendingGuestMessageCount: overrides.pendingGuestMessageCount ?? 0,
    interactionMode: overrides.interactionMode ?? "default",
    latestRun: overrides.latestRun ?? null,
    runtime: overrides.runtime ?? null,
    connectionPhase: overrides.connectionPhase,
    remoteWorking: overrides.remoteWorking,
    pendingBackgroundTasks: overrides.pendingBackgroundTasks ?? [],
    blockedOnThreadWait: overrides.blockedOnThreadWait ?? false,
    lastVisitedAt: overrides.lastVisitedAt ?? null,
  };
}

const SAMPLE_QUOTE: ExtractedPageQuote = {
  kind: "x-post",
  title: "Alice (@alice): Hello world",
  url: "https://x.com/alice/status/123456",
  text: "Hello world from X",
  source: "X",
  truncated: false,
  partial: false,
  translated: false,
  fallback: false,
};

describe("quote delivery & target grouping", () => {
  it("delivers standard quote: comment to unopened existing thread and new draft without sending", () => {
    const store = useComposerDraftStore.getState();
    const unopenedRef = scopeThreadRef(ENV_ID, ThreadId.make("thread-unopened"));

    const inserted = deliverQuoteToThread(unopenedRef, SAMPLE_QUOTE, mSource);
    expect(isQuoteComment(inserted)).toBe(true);
    expect(inserted.sectionId.startsWith("quote:")).toBe(true);
    expect(inserted.filePath).toBe("https://x.com/alice/status/123456");
    expect(inserted.diff).toBe("Hello world from X");

    const unopenedDraft = useComposerDraftStore.getState().getComposerDraft(unopenedRef);
    expect(unopenedDraft?.reviewComments).toHaveLength(1);
    expect(unopenedDraft?.reviewComments[0]?.id).toBe(inserted.id);
    expect(unopenedDraft?.prompt).toContain("t3-context://v1/review-comment/");

    // 新草稿会话（通过 draftId 登记到 store）也能可靠写入并读回
    const draftId = DraftId.make("draft-quote-1");
    const draftThreadId = ThreadId.make("thread-draft-1");
    const projectRef = scopeProjectRef(ENV_ID, PROJ_ALPHA);
    store.setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), projectRef, draftId, {
      threadId: draftThreadId,
    });
    const draftThreadRef = scopeThreadRef(ENV_ID, draftThreadId);

    const draftInserted = deliverQuoteToThread(draftThreadRef, SAMPLE_QUOTE, mSource, { draftId });
    expect(isQuoteComment(draftInserted)).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.reviewComments).toHaveLength(
      1,
    );
  });

  it("groups active threads before settled/snoozed threads, excludes archived/current/child, and filters by search", () => {
    const now = "2026-12-07T02:00:00.000Z";
    const currentRef = scopeThreadRef(ENV_ID, ThreadId.make("t-current"));
    const projects = [
      { environmentId: ENV_ID, id: PROJ_ALPHA, title: "Universe" },
      { environmentId: ENV_ID, id: PROJ_BETA, title: "Desktop App" },
    ];
    const shells: QuoteTargetShellInput[] = [
      makeShell({
        id: "t-current",
        title: "Current Thread",
        updatedAt: "2026-12-07T01:59:00.000Z",
      }),
      makeShell({ id: "t-archived", title: "Archived", archivedAt: "2026-12-06T00:00:00.000Z" }),
      makeShell({
        id: "t-subagent",
        title: "Subagent Child",
        lineage: {
          parentThreadId: ThreadId.make("t-current"),
          relationshipToParent: "subagent",
          rootThreadId: ThreadId.make("t-current"),
          sideChat: false,
          workflowStep: false,
        },
      }),
      makeShell({
        id: "t-recent",
        title: "Recent Active",
        projectId: PROJ_BETA,
        updatedAt: "2026-12-07T01:50:00.000Z",
      }),
      makeShell({
        id: "t-pinned",
        title: "Pinned Active",
        pinnedAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-05T00:00:00.000Z",
      }),
      makeShell({
        id: "t-settled",
        title: "Old Settled",
        settledOverride: "settled",
        updatedAt: "2026-12-07T01:55:00.000Z",
      }),
      makeShell({
        id: "t-snoozed",
        title: "Snoozed Later",
        snoozedUntil: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-07T01:56:00.000Z",
      }),
    ];

    const groups = buildQuoteTargetGroups({
      resolve: mSource,
      shells,
      projects,
      currentThreadRef: currentRef,
      now,
    });
    expect(groups.active.map((t) => t.threadRef.threadId)).toEqual(["t-pinned", "t-recent"]);
    expect(groups.deferred.map((t) => [t.threadRef.threadId, t.deferredReason])).toEqual([
      ["t-snoozed", "snoozed"],
      ["t-settled", "settled"],
    ]);

    const filteredByProject = buildQuoteTargetGroups({
      resolve: mSource,
      shells,
      projects,
      currentThreadRef: currentRef,
      query: "desktop",
      now,
    });
    expect(filteredByProject.active.map((t) => t.threadRef.threadId)).toEqual(["t-recent"]);
    expect(filteredByProject.deferred).toHaveLength(0);
  });
});
