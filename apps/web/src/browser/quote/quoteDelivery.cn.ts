import type { M } from "gt-react";
import { msg } from "gt-react";
import {
  scopeProjectRef,
  scopedProjectKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { isQuoteComment } from "@t3tools/shared/composerQuote";

import { resolveThreadStatusPill, type ThreadStatusPill } from "~/components/Sidebar.logic";
import { useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import { addQuoteToComposer, type ComposerQuote } from "~/browser/composerQuote";
import type { ReviewCommentContext } from "~/reviewCommentContext";

import type { ExtractedPageQuote, PageQuoteKind } from "./types.cn";

export function formatQuoteKindLabel(kind: PageQuoteKind, resolve: M): string {
  switch (kind) {
    case "selection":
      return resolve(msg("Web selection"));
    case "x-post":
      return resolve(msg("X post"));
    case "article":
      return resolve(msg("Page text"));
    case "fallback":
      return resolve(msg("Link only"));
  }
}

function toComposerQuote(quote: ExtractedPageQuote): ComposerQuote {
  return {
    title: quote.title,
    text: quote.text,
    url: quote.url,
    source: quote.source,
  };
}

/**
 * 统一通过标准 `quote:` 网页引文（addQuoteToComposer / buildQuoteComment）写入目标草稿，
 * 写入后立刻读回核验，绝不自动发送。
 */
export function deliverQuoteToThread(
  threadRef: ScopedThreadRef,
  quote: ExtractedPageQuote,
  resolve: M,
  options?: { readonly draftId?: DraftId | undefined },
): ReviewCommentContext {
  const store = useComposerDraftStore.getState();
  const beforeIds = new Set(
    (store.getComposerDraft(threadRef)?.reviewComments ?? []).map((entry) => entry.id),
  );

  addQuoteToComposer(threadRef, toComposerQuote(quote));

  const afterStore = useComposerDraftStore.getState();
  const afterDraft = afterStore.getComposerDraft(threadRef);
  const inserted =
    afterDraft?.reviewComments.find((entry) => !beforeIds.has(entry.id)) ??
    afterDraft?.reviewComments.at(-1) ??
    null;

  if (!inserted || !isQuoteComment(inserted)) {
    throw new Error(resolve(msg("Could not add the web quote to the target draft.")));
  }

  if (options?.draftId !== undefined) {
    const draftCheck = afterStore.getComposerDraft(options.draftId);
    if (!draftCheck?.reviewComments.some((entry) => entry.id === inserted.id)) {
      throw new Error(resolve(msg("The new draft did not receive the web quote.")));
    }
  }

  return inserted;
}

export type QuoteTargetShellInput = ThreadSnoozeShell &
  Pick<
    EnvironmentThreadShell,
    | "environmentId"
    | "id"
    | "projectId"
    | "title"
    | "lineage"
    | "archivedAt"
    | "deletedAt"
    | "settledOverride"
    | "settledAt"
    | "pinnedAt"
    | "createdAt"
    | "updatedAt"
    | "latestUserMessageAt"
    | "hasActionableProposedPlan"
    | "interactionMode"
    | "latestRun"
    | "runtime"
    | "connectionPhase"
    | "remoteWorking"
    | "pendingBackgroundTasks"
    | "blockedOnThreadWait"
    | "lastVisitedAt"
  >;

export interface QuoteTargetProjectInput {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
}

export type QuoteTargetDeferredReason = "settled" | "snoozed";

export interface QuoteTargetThread {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly projectName: string;
  readonly sortTimestamp: string;
  readonly pinned: boolean;
  readonly deferredReason: QuoteTargetDeferredReason | null;
  readonly statusPill: ThreadStatusPill | null;
}

function parseMillis(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function compareTargetThreads(
  left: QuoteTargetThread,
  right: QuoteTargetThread,
  prioritizePinned: boolean,
): number {
  if (prioritizePinned && left.pinned !== right.pinned) {
    return left.pinned ? -1 : 1;
  }
  const delta = parseMillis(right.sortTimestamp) - parseMillis(left.sortTimestamp);
  if (delta !== 0) return delta;
  return left.title.localeCompare(right.title);
}

/** 按侧栏口径将可选会话分为活跃（置顶与最近优先）和已处理/稍后处理两组，并按标题或项目名过滤。 */
export function buildQuoteTargetGroups(input: {
  readonly shells: ReadonlyArray<QuoteTargetShellInput>;
  readonly resolve: M;
  readonly projects: ReadonlyArray<QuoteTargetProjectInput>;
  readonly currentThreadRef?: ScopedThreadRef | null | undefined;
  readonly query?: string | undefined;
  readonly now?: string | undefined;
}): {
  readonly active: ReadonlyArray<QuoteTargetThread>;
  readonly deferred: ReadonlyArray<QuoteTargetThread>;
} {
  const { resolve } = input;
  const now = input.now ?? new Date().toISOString();
  const normalizedQuery = input.query?.trim().toLowerCase() ?? "";
  const projectNames = new Map<string, string>();
  for (const project of input.projects) {
    projectNames.set(
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    );
  }

  const active: QuoteTargetThread[] = [];
  const deferred: QuoteTargetThread[] = [];

  for (const shell of input.shells) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    if (!isListedThreadLineage(shell.lineage)) continue;
    if (
      input.currentThreadRef &&
      shell.environmentId === input.currentThreadRef.environmentId &&
      shell.id === input.currentThreadRef.threadId
    ) {
      continue;
    }

    const projectName =
      projectNames.get(scopedProjectKey(scopeProjectRef(shell.environmentId, shell.projectId))) ??
      resolve(msg("Untitled project"));
    const title = shell.title.trim() || resolve(msg("Untitled thread"));

    if (
      normalizedQuery.length > 0 &&
      !title.toLowerCase().includes(normalizedQuery) &&
      !projectName.toLowerCase().includes(normalizedQuery)
    ) {
      continue;
    }

    const snoozed = effectiveSnoozed(shell, { now });
    const settled = shell.settledOverride === "settled";
    const deferredReason: QuoteTargetDeferredReason | null = snoozed
      ? "snoozed"
      : settled
        ? "settled"
        : null;
    const sortTimestamp =
      shell.updatedAt || shell.latestUserMessageAt || shell.settledAt || shell.createdAt;
    const entry: QuoteTargetThread = {
      threadRef: scopeThreadRef(shell.environmentId, shell.id),
      title,
      projectName,
      sortTimestamp,
      pinned: shell.pinnedAt !== null,
      deferredReason,
      statusPill: resolveThreadStatusPill({ thread: shell }),
    };

    if (deferredReason === null) active.push(entry);
    else deferred.push(entry);
  }

  active.sort((left, right) => compareTargetThreads(left, right, true));
  deferred.sort((left, right) => compareTargetThreads(left, right, false));

  return { active, deferred };
}
