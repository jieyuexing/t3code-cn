/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDotIcon,
  CirclePauseIcon,
  CircleIcon,
  ListTodoIcon,
} from "lucide-react";
import { useState } from "react";

import { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "~/components/chat/threadDetailsPanelStyles";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import {
  formatPlanElapsed,
  groupPlanSteps,
  planProgress,
  planRows,
  previewPendingSteps,
  type PlanDensity,
  type PlanStep,
} from "./threadPlan.logic";
import { useThreadPlan, useThreadPlanProgress } from "./useThreadPlan";

const STEP_ROW_CLASS = "flex items-start gap-2.5 rounded-lg px-2.5 py-1 text-xs/5";
const STEP_ICON_CLASS = "mt-0.5 size-4 shrink-0";
const LIST_CLASS = "m-0 max-h-48 list-none overflow-y-auto p-0";

function Elapsed({ anchor }: { anchor: string }) {
  const nowMinute = useNowMinute();
  const elapsedMs = Date.parse(`${nowMinute}:00Z`) - Date.parse(anchor);
  return (
    <span className="ms-auto shrink-0 text-2xs/5 tabular-nums text-muted-foreground">
      {formatPlanElapsed(elapsedMs)}
    </span>
  );
}

function PlanTitle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const progress = useThreadPlanProgress(threadRef);
  if (progress === null) return null;
  return (
    <div className="flex min-h-8 min-w-0 items-center gap-2.5 px-2.5">
      {progress.complete ? (
        <CheckIcon aria-hidden className="size-4 shrink-0 text-success" />
      ) : (
        <ListTodoIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
      )}
      <span
        className={cn(
          "min-w-0 truncate text-sm font-medium",
          progress.stopped ? "text-muted-foreground" : "text-foreground/80",
        )}
      >
        {progress.complete ? "Plan complete" : "Plan"}{" "}
        <span className="font-normal tabular-nums text-muted-foreground">
          {progress.done}/{progress.total}
          {progress.stopped ? " · stopped" : ""}
        </span>
      </span>
    </div>
  );
}

const STEP_ICONS = {
  done: CheckIcon,
  running: CircleDotIcon,
  stopped: CirclePauseIcon,
  pending: CircleIcon,
};

function StepRow({
  step,
  tone,
}: {
  step: PlanStep;
  tone: "done" | "running" | "stopped" | "pending";
}) {
  const Icon = STEP_ICONS[tone];
  return (
    <li className={cn(STEP_ROW_CLASS, tone === "running" && "bg-primary/8")} data-plan-step={tone}>
      <Icon
        aria-hidden
        className={cn(
          STEP_ICON_CLASS,
          tone === "done" && "text-success",
          tone === "running" && "text-primary",
          tone === "stopped" && "text-muted-foreground",
          tone === "pending" && "text-muted-foreground/40",
        )}
      />
      <Tooltip>
        <TooltipTrigger
          delay={400}
          render={
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                tone === "running" ? "font-medium text-foreground/90" : "text-muted-foreground",
              )}
            />
          }
        >
          <span className="sr-only">{tone}: </span>
          {step.text}
        </TooltipTrigger>
        <TooltipPopup side="left">{step.text}</TooltipPopup>
      </Tooltip>
      {tone === "running" && step.durationAnchorAt !== undefined ? (
        <Elapsed anchor={step.durationAnchorAt} />
      ) : null}
      {tone === "done" && step.durationMs !== undefined ? (
        <span className="ms-auto shrink-0 text-2xs/5 tabular-nums text-muted-foreground/60">
          {formatDuration(step.durationMs)}
        </span>
      ) : null}
    </li>
  );
}

function ToggleRow({
  expanded,
  onToggle,
  children,
}: {
  expanded: boolean;
  onToggle: () => void;
  children: string;
}) {
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <ThreadDetailsControl
      variant="ghost"
      size="sm"
      part="row"
      tone="muted"
      aria-expanded={expanded}
      onClick={onToggle}
      className="w-full active:scale-100"
    >
      <Chevron aria-hidden className="size-4 shrink-0" />
      {children}
    </ThreadDetailsControl>
  );
}

/** The newest todo list of a thread, at the top of the details card. Renders nothing without one. */
export function ThreadPlanSection(props: { threadRef: ScopedThreadRef; density: PlanDensity }) {
  // The card keeps one instance across threads, so open lists reset with the thread.
  return (
    <ThreadPlanBody
      key={`${props.threadRef.environmentId}:${props.threadRef.threadId}`}
      {...props}
    />
  );
}

function ThreadPlanBody({
  threadRef,
  density,
}: {
  threadRef: ScopedThreadRef;
  density: PlanDensity;
}) {
  const selected = useThreadPlan(threadRef);
  const [doneOpen, setDoneOpen] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  if (selected === null) return null;
  const { plan } = selected;
  const { complete, stopped } = planProgress(selected);
  const groups = groupPlanSteps(plan.steps);
  const runningTone = stopped ? "stopped" : "running";
  const rows = planRows(density);
  const pending = previewPendingSteps(groups.pending, pendingOpen);
  const percent = Math.round((groups.done.length / plan.steps.length) * 100);
  // A running step is listed with the others in full; compact and essential keep only the current one.
  const showCurrentOnly = rows.current && !rows.lists && !complete && groups.current !== null;

  return (
    <section
      aria-label="Plan"
      data-thread-plan
      // The Workspace section that follows has no rule of its own.
      className="border-border/65 px-2 pt-2 pb-2.5 [&:has(~section[aria-label=Workspace])]:border-b"
    >
      <div className="flex flex-col">
        <PlanTitle threadRef={threadRef} />
        {rows.bar ? (
          // Kept when complete, so the title and bar are the same height at every progress.
          <div
            role={complete ? undefined : "progressbar"}
            aria-label={complete ? undefined : "Plan progress"}
            aria-valuemin={complete ? undefined : 0}
            aria-valuemax={complete ? undefined : plan.steps.length}
            aria-valuenow={complete ? undefined : groups.done.length}
            className={cn(
              "mx-2.5 mb-1 h-0.5 overflow-hidden rounded-full",
              !complete && "bg-foreground/10",
            )}
          >
            {complete ? null : (
              <div className="h-full rounded-full bg-success" style={{ width: `${percent}%` }} />
            )}
          </div>
        ) : null}
        {showCurrentOnly && groups.current ? (
          <ul className="m-0 list-none p-0">
            <StepRow
              step={groups.current}

              tone={groups.current.status === "running" ? runningTone : "pending"}
            />
          </ul>
        ) : null}
        {rows.lists && !complete ? (
          // Everything under the bar grows and shrinks with progress, so the card's density
          // measure leaves it out, as it does for the other lists.
          <div data-thread-plan-list>
            {groups.done.length > 0 ? (
              <>
                <ToggleRow expanded={doneOpen} onToggle={() => setDoneOpen(!doneOpen)}>
                  {`${groups.done.length} done`}
                </ToggleRow>
                {doneOpen ? (
                  <ul className={LIST_CLASS}>
                    {groups.done.map((step) => (
                      <StepRow key={step.id} step={step} tone="done" />
                    ))}
                  </ul>
                ) : null}
              </>
            ) : null}
            {groups.running.length > 0 ? (
              <ul className="m-0 list-none p-0">
                {groups.running.map((step) => (
                  <StepRow key={step.id} step={step} tone={runningTone} />
                ))}
              </ul>
            ) : null}
            {pending.shown.length > 0 ? (
              <ul className={LIST_CLASS}>
                {pending.shown.map((step) => (
                  <StepRow key={step.id} step={step} tone="pending" />
                ))}
              </ul>
            ) : null}
            {pending.hidden > 0 || pendingOpen ? (
              <ToggleRow expanded={pendingOpen} onToggle={() => setPendingOpen(!pendingOpen)}>
                {pendingOpen ? "Show less" : `+${pending.hidden} more`}
              </ToggleRow>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
