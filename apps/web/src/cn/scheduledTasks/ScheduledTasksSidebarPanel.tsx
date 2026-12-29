import { scheduledRelativeLabel } from "~/components/settings/scheduledTasksSettings.logic";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScheduledTask, reportedScheduledRunStatus } from "@t3tools/contracts/scheduledTask";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages, T } from "gt-react";
import { CalendarClockIcon, ChevronDownIcon, PlayIcon, Settings2Icon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { STATUS_DOT_CLASS } from "~/components/chat/ThreadAutomationsPanel";
import { useNowMinute } from "~/hooks/useNowMinute";
import { scheduleLabel } from "~/components/settings/scheduledTasksSettings.logic";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarGroup, SidebarMenuButton } from "~/components/ui/sidebar";
import { Switch } from "~/components/ui/switch";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { arrangeScheduledTasks, isTaskAbnormal, taskRowTarget } from "./scheduledTasksPanel.logic";
import { useScheduledTasksStore } from "./scheduledTasksStore.cn";
import { useScheduledTasksAtom } from "./useScheduledTasksAtom.cn";

const selectShellReadable = (shell: object | null) => shell !== null;

function dotClass(task: ScheduledTask): string {
  if (isTaskAbnormal(task)) return STATUS_DOT_CLASS.failed;
  if (!task.enabled) return "border border-muted-foreground/50";
  const status = reportedScheduledRunStatus(task);
  return cn(STATUS_DOT_CLASS[status], status === "running" && "motion-safe:animate-pulse");
}

function useTaskActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId),
  );
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "sidebar scheduled task toggle",
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "sidebar scheduled task run now",
  });
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const busyRef = useRef(false);

  const perform = async (
    task: ScheduledTask,
    title: string,
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    if (busyRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    busyRef.current = true;
    setBusyTaskId(task.id);
    // Atom commands settle to a result and never reject, so the reset always runs.
    const result = await command();
    busyRef.current = false;
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: thrownErrorMessage(error, m) ?? String(error),
        }),
      );
    }
  };

  return {
    canOperate,
    busyTaskId,
    toggleEnabled: (task: ScheduledTask, enabled: boolean) =>
      perform(task, gt`Could not update automation`, () =>
        setTaskEnabled({ environmentId, input: { id: task.id, enabled } }),
      ),
    runNow: (task: ScheduledTask) =>
      perform(task, gt`Could not run automation`, () =>
        runTaskNow({ environmentId, input: { id: task.id } }),
      ),
  };
}

function TaskSubline(props: {
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
}) {
  const { task } = props;
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const status = reportedScheduledRunStatus(task);
  const blocked = task.blockedByPolicy !== undefined && task.blockedByPolicy !== "";
  return (
    <>
      {status === "failed" ? (
        <span className="text-destructive">{gt`Last run failed · `}</span>
      ) : null}
      {blocked ? <span className="text-destructive">{task.blockedByPolicy} · </span> : null}
      {status === "running" ? gt`Running · ` : status === "queued" ? gt`Queued · ` : null}
      {scheduleLabel(task.schedule, timestampFormat, props.timeZone, task.nextRunAt, m)}
      {task.enabled && !blocked && task.nextRunAt !== null
        ? gt` · Next ${{ time: scheduledRelativeLabel(task.nextRunAt, now, m) }}`
        : null}
      {task.threadId === null ? gt` · No thread` : null}
    </>
  );
}

function TaskRow(props: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly actions: ReturnType<typeof useTaskActions>;
}) {
  const gt = useGT();
  const { environmentId, task, actions } = props;
  const navigate = useNavigate();
  const ref = task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId);
  const threadReadable = useQuietThreadShellSelector(ref, selectShellReadable);
  const busy = actions.busyTaskId !== null;
  const status = reportedScheduledRunStatus(task);

  const open = () => {
    if (ref !== null && taskRowTarget({ threadId: task.threadId, threadReadable }) === "thread") {
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
      return;
    }
    void navigate({
      to: "/settings/scheduled-tasks",
      search: { environmentId, taskId: task.id },
    });
  };

  return (
    <li className="group/task flex min-h-[42px] items-center rounded-lg hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover">
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.25 pr-2 pl-2.5 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={open}
      >
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClass(task))} />
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block truncate text-sm font-medium",
              task.enabled ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
            )}
          >
            {task.title}
          </span>
          <span className="block truncate text-2xs text-sidebar-muted-foreground">
            <TaskSubline task={task} timeZone={props.timeZone} />
          </span>
        </span>
      </button>
      <span className="hidden shrink-0 items-center gap-0.5 pr-2 group-focus-within/task:flex group-hover/task:flex">
        {task.schedule.type === "webhook" ? null : (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Run ${{ title: task.title }} now`}
                disabled={
                  !actions.canOperate || busy || status === "running" || status === "queued"
                }
                onClick={() => void actions.runNow(task)}
              />
            }
            label={gt`Run now`}
          >
            <PlayIcon />
          </SharedTooltipTrigger>
        )}
        <Switch
          size="sm"
          checked={task.enabled}
          disabled={!actions.canOperate || busy}
          aria-label={
            task.enabled
              ? gt`Disable ${{ title: task.title }}`
              : gt`Enable ${{ title: task.title }}`
          }
          onCheckedChange={(enabled) => void actions.toggleEnabled(task, enabled)}
        />
      </span>
    </li>
  );
}

function TaskGroup(props: {
  readonly label: string;
  readonly count: number;
  readonly expanded?: boolean;
  readonly onToggle?: () => void;
  readonly children: React.ReactNode;
}) {
  const { expanded = true, onToggle } = props;
  const heading = (
    <>
      {onToggle === undefined ? null : (
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 transition-transform", !expanded && "-rotate-90")}
        />
      )}
      <span>{props.label}</span>
      <span className="tabular-nums">{props.count}</span>
    </>
  );
  return (
    <section className="flex flex-col gap-px">
      {onToggle === undefined ? (
        <h3 className="mt-1.5 flex h-7 items-center gap-1.5 px-2 text-2xs text-sidebar-muted-foreground">
          {heading}
        </h3>
      ) : (
        <button
          type="button"
          aria-expanded={expanded}
          className="mt-1.5 flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-2xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover"
          onClick={onToggle}
        >
          {heading}
        </button>
      )}
      {expanded ? (
        <ul className="m-0 flex list-none flex-col gap-px p-0">{props.children}</ul>
      ) : null}
    </section>
  );
}

/** Sits in the sidebar's fixed header, which hides its other children while the panel is open. */
export function ScheduledTasksSidebarHeader() {
  const gt = useGT();
  const closePanel = useScheduledTasksStore((store) => store.closePanel);
  const { environmentId } = useScheduledTasksAtom();
  const navigate = useNavigate();
  return (
    <div data-scheduled-tasks-header className="flex h-8 items-center gap-1">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            size="icon"
            type="button"
            isActive
            aria-label={gt`Back to threads`}
            className="size-7 shrink-0"
            onClick={closePanel}
          />
        }
        label={gt`Back to threads`}
      >
        <CalendarClockIcon />
      </SharedTooltipTrigger>
      <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-sidebar-foreground">
        <T>Scheduled tasks</T>
      </span>
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            size="icon"
            type="button"
            aria-label={gt`Manage scheduled tasks`}
            className="size-7 shrink-0"
            onClick={() =>
              void navigate({
                to: "/settings/scheduled-tasks",
                search: environmentId === null ? {} : { environmentId },
              })
            }
          />
        }
        label={gt`Manage scheduled tasks`}
      >
        <Settings2Icon />
      </SharedTooltipTrigger>
    </div>
  );
}

export function ScheduledTasksSidebarPanel() {
  const disabledExpanded = useScheduledTasksStore((store) => store.disabledExpanded);
  const toggleDisabledExpanded = useScheduledTasksStore((store) => store.toggleDisabledExpanded);
  const { environmentId, atom } = useScheduledTasksAtom();
  const query = useEnvironmentQuery(atom, useMessages());
  const navigate = useNavigate();
  const tasks = query.data?.tasks;
  const arranged = tasks === undefined ? null : arrangeScheduledTasks(tasks);
  const rootRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel borrows the hidden thread list's scroll viewport; start at the top and give the list its offset back once it is visible again.
  useLayoutEffect(() => {
    const viewport = rootRef.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!viewport) return;
    viewport.scrollTop = 0;
    return () => {
      const top = useScheduledTasksStore.getState().listScrollTop;
      requestAnimationFrame(() => {
        viewport.scrollTop = top;
      });
    };
  }, []);

  return (
    <SidebarGroup>
      <div ref={rootRef} className="flex min-w-0 flex-col gap-1">
        {environmentId === null || arranged === null ? (
          query.error ? (
            <p className="px-2 py-1.5 text-xs text-destructive" role="alert">
              {query.error}
            </p>
          ) : (
            <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground" role="status">
              <T>Loading tasks…</T>
            </p>
          )
        ) : tasks?.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground" role="status">
            <T>
              No scheduled tasks yet.{" "}
              <button
                type="button"
                className="cursor-pointer underline underline-offset-2 hover:text-sidebar-foreground"
                onClick={() =>
                  void navigate({ to: "/settings/scheduled-tasks", search: { environmentId } })
                }
              >
                Create one in Settings
              </button>
            </T>
          </p>
        ) : (
          <PanelLists
            environmentId={environmentId}
            arranged={arranged}
            timeZone={query.data?.timeZone}
            disabledExpanded={disabledExpanded}
            onToggleDisabled={toggleDisabledExpanded}
          />
        )}
      </div>
    </SidebarGroup>
  );
}

function PanelLists(props: {
  readonly environmentId: EnvironmentId;
  readonly arranged: ReturnType<typeof arrangeScheduledTasks>;
  readonly timeZone: string | undefined;
  readonly disabledExpanded: boolean;
  readonly onToggleDisabled: () => void;
}) {
  const gt = useGT();
  const actions = useTaskActions(props.environmentId);
  const row = (task: ScheduledTask) => (
    <TaskRow
      key={task.id}
      environmentId={props.environmentId}
      task={task}
      timeZone={props.timeZone}
      actions={actions}
    />
  );
  const { enabled, disabled } = props.arranged;
  return (
    <>
      {enabled.length === 0 ? null : (
        <TaskGroup label={gt({ context: "scheduled tasks group" })`Enabled`} count={enabled.length}>
          {enabled.map(row)}
        </TaskGroup>
      )}
      {disabled.length === 0 ? null : (
        <TaskGroup
          label={gt({ context: "scheduled tasks group" })`Disabled`}
          count={disabled.length}
          expanded={props.disabledExpanded}
          onToggle={props.onToggleDisabled}
        >
          {disabled.map(row)}
        </TaskGroup>
      )}
    </>
  );
}
