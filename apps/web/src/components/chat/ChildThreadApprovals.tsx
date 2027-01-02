import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  childPendingKindLabel,
  childPendingSourceLabel,
  childPendingTitle,
  createChildThreadPendingItemsAtom,
  createMountedChildPendingItemsAtom,
  displacedCustomAnswer,
  fullAccessOverrideExplanation,
  hasOwnBlockingPending,
  PUSH_HOOKS_APPROVAL_QUESTION,
  questionAnswerModel,
  seedUserInputDraftAnswers,
  selectShownPendingItem,
  userInputDraftKey,
  type ChildPendingItem,
  type ThreadPendingApproval,
  type PendingThreadRequests,
  type PickedPendingItem,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { UserInputAttachments } from "@t3tools/contracts/providerPolicy";
import * as Atom from "effect/reactivity/Atom";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { use, useState, type FormEvent, type ReactNode } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { getUploadedAttachments } from "~/lib/attachmentUploadQueue";
import {
  carryDisplacedCustomAnswerIntoPrompt,
  derivePendingUserInputProgress,
} from "~/pendingUserInput";
import {
  countQuestionAttachments,
  questionAttachmentDraftId,
  setQuestionAttachmentsAside,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "~/questionAttachments";
import { derivePendingUserInputs } from "~/session-logic";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  pendingRequestConnectionPhaseAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "~/textDirection";

import { CircleHelpFilledIcon } from "../Icons";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { ApprovalText } from "./ApprovalText";
import { BackgroundThreadContext } from "./backgroundThread";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import { pickedModel } from "./usePendingThreadRequests";

const NO_DISMISS = () => {};
const NO_ANSWERS: Record<string, PendingUserInputDraftAnswer> = {};
const NO_PENDING_REQUESTS_ATOM = Atom.make<PendingThreadRequests | null>(null);
const NO_THREAD_SHELL_ATOM = Atom.make<null>(null);

export const mountedChildPendingItemsAtom = createMountedChildPendingItemsAtom({
  threadShellsAtom: environmentThreadShells.threadShellsAtom,
  visibleThreadShellsAtom: environmentThreadShells.visibleThreadShellsAtom,
});

const childThreadPendingItemsAtom = createChildThreadPendingItemsAtom({
  childPendingThreadsAtom: environmentThreadShells.childPendingThreadsAtom,
  connectionPhaseAtom: pendingRequestConnectionPhaseAtom,
  mountedChildPendingItemsAtom,
  visibleThreadShellsAtom: environmentThreadShells.visibleThreadShellsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});

export interface ChildQuestionTarget {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly worktreePath: string | null;
  readonly modelSelection: ModelSelection;
}

/** What a child asks to do and the answers to it, without saying which child. */
export function ChildApprovalBody({
  entry,
  staleNote,
}: {
  entry: { readonly thread: ScopedThreadRef; readonly approval: ThreadPendingApproval };
  /** What to do when the session that asked is gone. */
  staleNote?: ReactNode;
}) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const gt = useGT();
  const messages = useMessages();
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { approval } = entry;
  return (
    <>
      {approval.pushHooks ? (
        <>
          <p className="mb-1">{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
          <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
        </>
      ) : (
        <ApprovalText text={approval.detail || approval.requestKind} />
      )}
      {approval.appName ? <p className="mt-2 text-muted-foreground">{approval.appName}</p> : null}
      {approval.responseCapability !== "live" ? (
        <p className="mt-2 text-warning">
          {staleNote ?? (
            <T>Provider process is gone. Interrupt or restart the child thread to respond.</T>
          )}
        </p>
      ) : null}
      {approval.reason ? <p className="mt-2 text-muted-foreground">{approval.reason}</p> : null}
      {approval.fullAccessOverride ? (
        <p className="mt-2 text-muted-foreground">
          {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <ComposerPendingApprovalActions
          environmentId={entry.thread.environmentId}
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={approval.responseCapability === "live"}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding || approval.responseCapability !== "live") return;
            setResponding(true);
            setError(null);
            const result = await respond({
              environmentId: entry.thread.environmentId,
              input: { threadId: entry.thread.threadId, requestId, decision },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setError(
                failure instanceof Error
                  ? failure.message
                  : gt`Failed to submit approval decision.`,
              );
            }
            setResponding(false);
            return result;
          }}
        />
      </div>
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

/** A child thread's question answered directly against its own draft and request id. */
export function ChildQuestionBody({
  thread,
  question: pending,
  staleNote,
}: {
  readonly thread: ChildQuestionTarget;
  readonly question: ThreadPendingUserInput;
  readonly staleNote: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, id: threadId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const stale = pending.responseCapability === "not_resumable";
  const canRespond = canOperate && !stale;
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftKey = userInputDraftKey(environmentId, threadId, pending.requestId);
  const stored = usePendingUserInputAnswers((state) => state[draftKey] ?? NO_ANSWERS);
  const index = usePendingUserInputQuestionIndex((state) => state[draftKey] ?? 0);
  const answers = seedUserInputDraftAnswers(pending.questions, stored);
  const progress = derivePendingUserInputProgress(pending.questions, answers, index);
  const active = progress.activeQuestion;

  const send = async (input: Parameters<typeof respond>[0]) => {
    if (responding || !canRespond) return;
    setResponding(true);
    setError(null);
    const result = await respond(input);
    setResponding(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Failed to submit user input.")),
      );
    }
  };
  const advance = () => {
    const current = {
      ...seedUserInputDraftAnswers(
        pending.questions,
        usePendingUserInputAnswers.getState()[draftKey] ?? NO_ANSWERS,
      ),
    };
    const now = derivePendingUserInputProgress(pending.questions, current, index);
    if (!now.canAdvance) return;
    if (!now.isLastQuestion) {
      usePendingUserInputQuestionIndex.setState({ [draftKey]: index + 1 });
      return;
    }
    const resolved = buildPendingUserInputAnswers(pending.questions, current);
    if (resolved === null) return;
    const attachmentsByQuestionId: Record<string, UserInputAttachments[string]> = {};
    for (const question of pending.questions) {
      const key = questionAttachmentDraftId(
        environmentId,
        threadId,
        pending.requestId,
        question.id,
      );
      if (countQuestionAttachments([key]) === 0) continue;
      const draft = useComposerDraftStore.getState().getComposerDraft(key);
      const files = draft ? [...draft.images, ...draft.files] : [];
      const uploaded = getUploadedAttachments({ environmentId, images: files });
      if (!uploaded || uploaded.length < countQuestionAttachments([key])) {
        setError(m(msg("Wait for attachments to finish uploading, or remove failed uploads.")));
        return;
      }
      attachmentsByQuestionId[question.id] = uploaded as UserInputAttachments[string];
    }
    void send({
      environmentId,
      input: {
        threadId,
        requestId: pending.requestId,
        answers: resolved,
        ...(Object.keys(attachmentsByQuestionId).length > 0 ? { attachmentsByQuestionId } : {}),
        ...questionAnswerModel(
          pending,
          thread.modelSelection,
          pickedModel(scopeThreadRef(environmentId, threadId)),
        ),
      },
    });
  };
  const update = (questionId: string, answer: PendingUserInputDraftAnswer) =>
    usePendingUserInputAnswers.setState((state) => ({
      [draftKey]: { ...state[draftKey], [questionId]: answer },
    }));
  const submitCustom = (event: FormEvent) => {
    event.preventDefault();
    advance();
  };

  return (
    <>
      <ComposerPendingUserInputPanel
        pendingUserInputs={derivePendingUserInputs([pending])}
        cwd={thread.worktreePath ?? undefined}
        threadRef={scopeThreadRef(environmentId, threadId)}
        disabled={!canRespond}
        respondingRequestIds={responding ? [pending.requestId] : []}
        answers={answers}
        questionIndex={index}
        onToggleOption={(questionId, optionValue) => {
          const question = pending.questions.find((entry) => entry.id === questionId);
          if (question === undefined) return false;
          const answer = togglePendingUserInputOptionSelection(
            question,
            answers[questionId],
            optionValue,
          );
          const displaced = displacedCustomAnswer(answers[questionId], answer);
          const target = scopeThreadRef(environmentId, threadId);
          const key = questionAttachmentDraftId(
            environmentId,
            threadId,
            pending.requestId,
            questionId,
          );
          if (setQuestionAttachmentsAside(key, target, target) === null) {
            setError(m(msg("The attachment limit has been reached.")));
            return false;
          }
          update(questionId, answer);
          if (displaced !== "") {
            const store = useComposerDraftStore.getState();
            store.setPrompt(
              target,
              carryDisplacedCustomAnswerIntoPrompt(
                store.getComposerDraft(target)?.prompt ?? "",
                displaced,
              ),
            );
          }
          return true;
        }}
        onAdvance={advance}
        onDismiss={NO_DISMISS}
        showHeader={false}
      />
      {active === null || active === undefined ? null : (
        <form className="flex items-center gap-2 px-4 pt-1 pb-3" onSubmit={submitCustom}>
          {active.allowCustomAnswer === false ? (
            <span className="flex-1" />
          ) : (
            <div className="flex-1">
              <Input
                size="sm"
                value={progress.customAnswer}
                disabled={responding || !canRespond}
                placeholder={
                  active.options.length > 0 ? gt`Or type another answer` : gt`Type your answer`
                }
                aria-label={gt`Your own answer`}
                onChange={(event) =>
                  update(
                    active.id,
                    setPendingUserInputCustomAnswer(active, answers[active.id], event.target.value),
                  )
                }
              />
            </div>
          )}
          {active.multiSelect ||
          progress.customAnswer.trim() !== "" ||
          active.options.length === 0 ? (
            <Button
              type="submit"
              size="sm"
              disabled={!progress.canAdvance || responding || !canRespond}
            >
              {progress.isLastQuestion ? <T>Send answer</T> : <T>Next question</T>}
            </Button>
          ) : null}
        </form>
      )}
      {stale ? <p className="px-4 pb-3 text-xs text-muted-foreground">{staleNote}</p> : null}
      {error === null ? null : (
        <p role="alert" className="px-4 pb-3 text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

/** Which question of the request this is, and the way out without an answer. */
export function ChildQuestionActions({
  thread,
  question: pending,
}: {
  readonly thread: Pick<ChildQuestionTarget, "environmentId" | "id">;
  readonly question: ThreadPendingUserInput;
}) {
  const gt = useGT();
  const { environmentId, id: threadId } = thread;
  const canRespond = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, "question dismissal");
  const [dismissing, setDismissing] = useState(false);
  const draftKey = userInputDraftKey(environmentId, threadId, pending.requestId);
  const index = usePendingUserInputQuestionIndex((state) => state[draftKey] ?? 0);
  return (
    <>
      {pending.questions.length > 1 ? (
        <span className="px-1 text-muted-foreground tabular-nums">
          {index + 1}/{pending.questions.length}
        </span>
      ) : null}
      {pending.dismissible ? (
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt`Dismiss question without answering`}
          title={gt`Dismiss question without answering`}
          disabled={dismissing || !canRespond}
          onClick={async () => {
            setDismissing(true);
            await dismiss({ environmentId, input: { threadId, requestId: pending.requestId } });
            setDismissing(false);
          }}
        >
          <XIcon />
        </Button>
      ) : null}
    </>
  );
}

export function OpenOriginalThreadSummary({
  item,
  onOpen,
}: {
  readonly item: Extract<ChildPendingItem, { readonly openOnly: true }>;
  readonly onOpen: () => void;
}) {
  const m = useMessages();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-1 pb-3 text-xs">
      <p className="min-w-0 flex-1 text-muted-foreground">{childPendingKindLabel(item.kind, m)}</p>
      <Button type="button" size="sm" variant="outline" onClick={onOpen}>
        {m(msg("Open thread"))}
      </Button>
    </div>
  );
}

export function ChildThreadApprovals({
  threadRef,
  onOpenThread,
}: {
  threadRef: ScopedThreadRef | null;
  onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const items = useAtomValue(childThreadPendingItemsAtom(threadRef));
  const ownerPending = useAtomValue(
    threadRef ? environmentThreadDetails.pendingRequestsAtom(threadRef) : NO_PENDING_REQUESTS_ATOM,
  );
  const ownerShell = useAtomValue(
    threadRef ? environmentThreadShells.threadShellAtom(threadRef) : NO_THREAD_SHELL_ATOM,
  );
  const ownerKey = threadRef ? `${threadRef.environmentId}\u0000${threadRef.threadId}` : "";
  const [pickedByOwner, setPickedByOwner] = useState<Readonly<Record<string, PickedPendingItem>>>(
    {},
  );
  const inBackground = use(BackgroundThreadContext);
  const ownerHasBlocking = hasOwnBlockingPending(ownerPending, ownerShell);

  const { index, item, folded } = selectShownPendingItem(
    items,
    pickedByOwner[ownerKey],
    ownerHasBlocking,
  );
  if (item === undefined) return null;

  const pick = (next: number, fold = false) => {
    const target = items[next];
    if (!target) return;
    setPickedByOwner((current) => ({
      ...current,
      [ownerKey]: { key: target.key, folded: fold },
    }));
  };
  const openItemThread = () => onOpenThread(item.thread.threadId, item.thread.environmentId);
  const sourceLabel = childPendingSourceLabel(item.source, m);
  const title = childPendingTitle(item, m);
  const staleNote = (
    <T>
      Provider process is gone. <InlineButton onClick={openItemThread}>Open thread</InlineButton> to
      respond.
    </T>
  );

  return (
    <section
      data-child-pending-requests
      aria-label={gt`${{ title }} needs you`}
      className="mb-2 flex max-h-96 flex-col overflow-y-auto rounded-xl border border-warning/40 bg-card"
    >
      <header className="flex min-h-9 items-center gap-1.5 ps-3.5 pe-2 py-1 text-xs">
        <CircleHelpFilledIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
          {sourceLabel}
        </span>
        <span className="flex min-w-0 flex-1 px-0.5">
          <InlineButton onClick={openItemThread}>
            <span className="truncate" dir={textDirection(title)}>
              {title}
            </span>
          </InlineButton>
        </span>
        {items.length > 1 ? (
          <span className="flex shrink-0 items-center text-muted-foreground tabular-nums">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Previous request`}
              disabled={index === 0}
              onClick={() => pick(index - 1)}
            >
              <ChevronLeftIcon className="rtl:rotate-180" />
            </Button>
            {gt({
              context: "position in a list, such as 1 of 3",
            })`${{ position: String(index + 1) }} of ${{ count: String(items.length) }}`}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Next request`}
              disabled={index === items.length - 1}
              onClick={() => pick(index + 1)}
            >
              <ChevronRightIcon className="rtl:rotate-180" />
            </Button>
          </span>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={folded ? gt`Show the request` : gt`Hide the request`}
          aria-expanded={!folded}
          onClick={() => pick(index, !folded)}
        >
          <ChevronDownIcon className={folded ? "rotate-180" : undefined} />
        </Button>
        {!item.openOnly && item.kind === "question" ? (
          <ChildQuestionActions
            key={item.key}
            thread={{ environmentId: item.thread.environmentId, id: item.thread.threadId }}
            question={item.question}
          />
        ) : null}
      </header>
      {folded ? null : (
        <BackgroundThreadContext value={inBackground || ownerHasBlocking}>
          {item.openOnly ? (
            <OpenOriginalThreadSummary item={item} onOpen={openItemThread} />
          ) : item.kind === "approval" ? (
            <div className="px-4 pt-1 pb-3 text-xs">
              <p className="mb-2 font-medium">
                <T>
                  Approval needed from{" "}
                  <Var>
                    <InlineButton onClick={openItemThread}>{item.title}</InlineButton>
                  </Var>
                </T>
              </p>
              <ChildApprovalBody
                key={item.key}
                entry={{ thread: item.thread, approval: item.approval }}
                staleNote={staleNote}
              />
            </div>
          ) : (
            <ChildQuestionBody
              key={item.key}
              thread={{
                environmentId: item.thread.environmentId,
                id: item.thread.threadId,
                worktreePath: item.worktreePath,
                modelSelection: item.modelSelection,
              }}
              question={item.question}
              staleNote={staleNote}
            />
          )}
        </BackgroundThreadContext>
      )}
    </section>
  );
}
