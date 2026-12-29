import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { useMessages } from "gt-react";
import { use, useState } from "react";

import { addQuoteToComposer, buildQuoteComment, type ComposerQuote } from "~/browser/composerQuote";
import { buildQuoteTargetGroups } from "~/browser/quote/quoteDelivery.cn";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { pinDraftEnvironment } from "~/lib/draftWorkspaceDefaults";
import { composerDraftPreview } from "~/lib/terminalContext";
import { randomUUID } from "~/lib/utils";
import { ReviewCommentContextSchema } from "~/reviewCommentContext";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentProjects } from "~/state/projects";
import { environmentSession, sessionHasScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { buildThreadRouteParams } from "~/threadRoutes";
import { textDirection } from "~/textDirection";

import type { HakenDesktopCopy } from "./copy.cn";

const isReviewCommentContext = Schema.is(ReviewCommentContextSchema);

export function MeetingQuoteDialog({
  host,
  copy,
  title,
  excerpt,
  checking,
  error,
  onClose,
  onConfirm,
}: {
  readonly host: string;
  readonly copy: HakenDesktopCopy;
  readonly title: string;
  readonly excerpt: string;
  readonly checking: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onConfirm: (write: (quote: ComposerQuote) => void | Promise<void>) => void;
}) {
  const resolve = useMessages();
  const registry = use(RegistryContext);
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const environmentId = EnvironmentId.make(host);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const accessible = hostEnvironmentId === host && canOperate;
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const shells = useVisibleThreadShells(accessible);
  const draftSessions = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const [query, setQuery] = useState("");
  const { active, deferred } = buildQuoteTargetGroups({
    shells: shells.filter((shell) => shell.environmentId === environmentId),
    projects,
    resolve,
    query,
  });
  const matches = (label: string) =>
    label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const projectMatches = projects.filter((project) => matches(project.title));
  const draftContents = useComposerDraftStore((store) => store.draftsByThreadKey);
  const draftMatches = projectMatches.flatMap((project) => {
    const drafts = Object.entries(draftSessions)
      .filter(
        ([, draft]) =>
          draft.environmentId === environmentId &&
          draft.projectId === project.id &&
          !draft.promotedTo,
      )
      .toSorted(
        ([leftId, left], [rightId, right]) =>
          right.createdAt.localeCompare(left.createdAt) || leftId.localeCompare(rightId),
      )
      .map(([key, draft]) => {
        const content = draftContents[key];
        return {
          draftId: DraftId.make(key),
          threadId: draft.threadId,
          projectId: project.id,
          preview: content ? composerDraftPreview(content, resolve).slice(0, 60) : "",
        };
      });
    return drafts.map((draft, index) => ({
      ...draft,
      title: copy.quoteExistingDraft(project.title),
      description:
        drafts.length < 2
          ? null
          : [copy.quoteDraftNumber(index + 1), draft.preview].filter(Boolean).join(" · "),
    }));
  });
  const canWrite = () =>
    registry.get(hostEnvironmentIdAtom) === host &&
    sessionHasScope(
      registry.get(environmentSession.sessionStateAtom(environmentId)),
      AuthOrchestrationOperateScope,
    );
  const assertWritable = () => {
    if (!canWrite()) throw new Error(copy.quoteUnavailable);
  };
  const projectIsAvailable = (projectId: (typeof projects)[number]["id"]) =>
    registry
      .get(environmentProjects.projectsAtom)
      .some(
        (project) =>
          project.id === projectId &&
          project.environmentId === environmentId &&
          project.archivedAt == null,
      );
  const writeToDraft = (
    target: Pick<(typeof draftMatches)[number], "draftId" | "threadId" | "projectId">,
    quote: ComposerQuote,
  ) => {
    assertWritable();
    const { draftId, threadId, projectId } = target;
    const store = useComposerDraftStore.getState();
    const matchesTarget = (draft: ReturnType<typeof store.getDraftSession>) =>
      draft !== null &&
      !draft.promotedTo &&
      draft.environmentId === environmentId &&
      draft.threadId === threadId &&
      draft.projectId === projectId;
    if (!matchesTarget(store.getDraftSession(draftId)) || !projectIsAvailable(projectId)) {
      throw new Error(copy.quoteTargetFailed);
    }
    const comment = buildQuoteComment(quote, randomUUID());
    if (!isReviewCommentContext(comment)) throw new Error(copy.quoteTargetFailed);

    // Use the route's draft id: a scoped thread ref can resolve a leftover composer key.
    pinDraftEnvironment(draftId);
    const pinned = store.getDraftSession(draftId);
    if (!matchesTarget(pinned) || pinned?.environmentSelection !== "manual") {
      throw new Error(copy.quoteTargetFailed);
    }
    store.addReviewComment(draftId, comment, { insertAtCaret: false });
    const confirmed = store.getDraftSession(draftId);
    if (
      !matchesTarget(confirmed) ||
      confirmed?.environmentSelection !== "manual" ||
      !store.getComposerDraft(draftId)?.reviewComments.some((current) => current.id === comment.id)
    ) {
      store.removeReviewComment(draftId, comment.id);
      throw new Error(copy.quoteTargetFailed);
    }
  };
  const notify = () => toastManager.add({ type: "success", title: copy.quoteSuccess });
  const openDraft = (draftId: DraftId) => {
    void navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{copy.quoteTitle}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="min-w-0 space-y-3">
            <div className="space-y-1 rounded-md border border-border bg-muted/30 p-3">
              <p className="wrap-break-word text-sm font-medium" dir={textDirection(title)}>
                {title}
              </p>
              <p
                className="max-h-28 overflow-auto whitespace-pre-wrap wrap-break-word text-sm"
                dir={textDirection(excerpt)}
              >
                {excerpt}
              </p>
            </div>
            <p className="text-xs text-muted-foreground">{copy.quoteDestinationNote}</p>
            {checking ? (
              <p role="status" className="text-sm">
                {copy.quotePending}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {!accessible ? (
              <p role="status" className="text-sm">
                {copy.quoteUnavailable}
              </p>
            ) : (
              <>
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label={copy.quoteSearch}
                  placeholder={copy.quoteSearch}
                />
                <ul className="max-h-64 space-y-1 overflow-auto">
                  {[...active, ...deferred].map(({ threadRef, title, projectName }) => (
                    <li key={threadRef.threadId}>
                      <Button
                        size="sm"
                        className="max-w-full"
                        variant="ghost"
                        disabled={checking}
                        onClick={() =>
                          onConfirm((quote) => {
                            assertWritable();
                            const shell = registry.get(
                              environmentThreadShells.threadShellAtom(threadRef),
                            );
                            if (
                              !shell ||
                              shell.archivedAt !== null ||
                              shell.deletedAt !== null ||
                              !isListedThreadLineage(shell.lineage)
                            ) {
                              throw new Error(copy.quoteTargetFailed);
                            }
                            addQuoteToComposer(threadRef, quote);
                            notify();
                            void navigate({
                              to: "/$environmentId/$threadId",
                              params: buildThreadRouteParams(threadRef),
                            });
                          })
                        }
                      >
                        <span className="min-w-0 truncate" dir="auto">
                          {title}
                        </span>
                        <span className="min-w-0 truncate text-xs text-muted-foreground" dir="auto">
                          {projectName}
                        </span>
                      </Button>
                    </li>
                  ))}
                  {draftMatches.map((target) => (
                    <li key={target.draftId}>
                      <Button
                        size="sm"
                        className="max-w-full"
                        variant="ghost"
                        disabled={checking}
                        onClick={() =>
                          onConfirm((quote) => {
                            writeToDraft(target, quote);
                            notify();
                            openDraft(target.draftId);
                          })
                        }
                      >
                        <span className="min-w-0 truncate" dir="auto">
                          {target.title}
                        </span>
                        {target.description ? (
                          <span
                            className="min-w-0 truncate text-xs text-muted-foreground"
                            dir="auto"
                          >
                            {target.description}
                          </span>
                        ) : null}
                      </Button>
                    </li>
                  ))}
                  {projectMatches.map((project) => (
                    <li key={project.id}>
                      <Button
                        size="sm"
                        className="max-w-full"
                        variant="outline"
                        disabled={checking}
                        onClick={() =>
                          onConfirm((quote) => {
                            assertWritable();
                            if (!projectIsAvailable(project.id)) {
                              throw new Error(copy.quoteTargetFailed);
                            }
                            return handleNewThread(scopeProjectRef(environmentId, project.id), {
                              environmentSelection: "manual",
                              reuseDraftOnTargetEnvironmentOnly: true,
                              onDraftReady: ({ draftId, threadId }) => {
                                writeToDraft({ draftId, threadId, projectId: project.id }, quote);
                                notify();
                              },
                            }).then((opened) => {
                              if (!opened) throw new Error(copy.quoteTargetFailed);
                            });
                          })
                        }
                      >
                        <span className="min-w-0 truncate" dir="auto">
                          {copy.quoteNewDraft(project.title)}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
                {active.length + deferred.length + draftMatches.length + projectMatches.length ===
                0 ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {copy.quoteNoTargets}
                  </p>
                ) : null}
              </>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
