import { useAtomValue } from "@effect/atom-react";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import { threadCanMoveNow } from "@t3tools/client-runtime/state/peerLinks";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HostPressureLevel } from "@t3tools/contracts/resourceTelemetry";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useHiddenThreadDetailsMachines } from "../../cn/settings/displayPrefs.cn";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import {
  useEnvironmentMachines,
  useEnvironments,
  type EnvironmentPresentation,
} from "../../state/environments";
import { useQuietThreadShell } from "../../state/entities";
import { environmentHostPressureAtom } from "../../state/presentation";
import { canMoveThreadsAtom, openThreadHandoffDialog } from "../../state/threadHandoff";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useMachineLoadInView, useMachineLoadReading } from "./MachineLoadReading.cn";
import { DiskTooltip, ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";

export function ThreadDetailsMachineTable({
  threadRef,
  isServerThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly isServerThread: boolean;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const kinds = useEnvironmentMachines();
  const active = useMachineLoadInView();
  const [hidden, setHidden] = useHiddenThreadDetailsMachines();
  const source = environments.find((machine) => machine.environmentId === threadRef.environmentId);
  const others = environments.filter((machine) => machine !== source);
  const ordered = source ? [source, ...others] : others;
  const visible = ordered.filter((machine) => !hidden.includes(machine.environmentId));
  const thread = useQuietThreadShell(isServerThread ? threadRef : null);
  const canMove = useAtomValue(canMoveThreadsAtom(threadRef.environmentId));

  let blocked: string | null = null;
  if (thread === null) {
    blocked = gt`Start the thread before moving it.`;
  } else if (source?.connection.phase !== "connected") {
    blocked = gt`The thread's machine is disconnected.`;
  } else if (!threadCanMoveNow(thread)) {
    if (threadRuntimeIsActive(thread.runtime)) {
      blocked = gt`The thread is running.`;
    } else if (thread.pendingBackgroundTasks.some((task) => task.kind === "subagent")) {
      blocked = gt`The thread has pending subagents.`;
    } else {
      blocked = gt`This thread cannot move right now.`;
    }
  } else if (!canMove) {
    blocked = gt`Moving threads is unavailable on this connection.`;
  }

  if (ordered.length < 2) {
    return <ThreadDetailsMachineLoad environmentId={threadRef.environmentId} />;
  }
  const headerOnly = visible.length === 0;
  const machineLabel =
    visible.length === ordered.length
      ? gt`Machine`
      : gt`Machine ${{ visible: visible.length }}/${{ total: ordered.length }}`;
  const cpu = gt({ context: "machine load row label" })`CPU`;
  const memory = gt({ context: "machine load row label" })`Memory`;
  const disk = gt({ context: "machine load row label" })`Disk`;

  return (
    <section
      aria-label={gt`Machine load`}
      data-thread-details-compact-rows
      // 只剩表头时也要容纳拖动手柄，避免手柄撑出滚动区后触发渐隐。
      className={cn("@container pt-0.5 pb-px", headerOnly && "min-h-8")}
    >
      <div className="grid grid-cols-[minmax(0,90px)_minmax(26px,0.65fr)_minmax(41px,1fr)_minmax(41px,1fr)_12px] gap-x-1 ps-4.75 pe-0.5 @min-[260px]:gap-x-2 @min-[260px]:pe-1.5">
        <div
          data-machine-load-header
          className={cn(
            "col-span-full grid grid-cols-subgrid items-center text-3xs/[14px] text-muted-foreground",
            headerOnly ? "h-7" : "h-[14px]",
          )}
        >
          <Menu modal={false}>
            <MenuTrigger
              aria-label={gt`Choose machines to show`}
              render={
                <button
                  type="button"
                  className="flex h-full min-w-0 items-center gap-0.5 rounded-sm text-start hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring"
                />
              }
            >
              <span className="truncate">{machineLabel}</span>
              <ChevronDownIcon className="size-2.5 shrink-0" aria-hidden />
            </MenuTrigger>
            <MenuPopup align="start">
              {ordered.map(({ environmentId, label }) => (
                <MenuCheckboxItem
                  key={environmentId}
                  checked={!hidden.includes(environmentId)}
                  closeOnClick={false}
                  onCheckedChange={(checked) =>
                    setHidden((previous) =>
                      checked
                        ? previous.filter((id) => id !== environmentId)
                        : [...new Set([...previous, environmentId])],
                    )
                  }
                >
                  <span dir="auto" className="truncate">
                    {label}
                  </span>
                </MenuCheckboxItem>
              ))}
            </MenuPopup>
          </Menu>
          <span className="truncate">{cpu}</span>
          <span className="truncate">{memory}</span>
          <span className="truncate">{disk}</span>
        </div>
        {visible.map((machine) => (
          <MachineLoadRow
            key={machine.environmentId}
            machine={machine}
            kind={kinds.get(machine.environmentId) ?? "server"}
            current={machine === source}
            active={active}
            blocked={blocked}
            threadRef={threadRef}
          />
        ))}
      </div>
    </section>
  );
}

function MachineLoadRow({
  machine,
  kind,
  current,
  active,
  blocked,
  threadRef,
}: {
  readonly machine: EnvironmentPresentation;
  readonly kind: EnvironmentMachineKind;
  readonly current: boolean;
  readonly active: boolean;
  readonly blocked: string | null;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const connected = machine.connection.phase === "connected";
  const sample = useMachineLoadReading(machine.environmentId, connected, active);
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(machine.environmentId),
  );
  const storage = sample === null ? null : summarizeHostStorage(sample);
  const cpu = sample?.cpuUtilization == null ? null : percentOf(sample.cpuUtilization);
  const memory = sample && sample.totalMemoryBytes > 0 ? sample.availableMemoryBytes : null;
  const disk = storage?.primary ?? null;
  const ioPressure = pressure?.io;
  const diskPressure =
    ioPressure === "severe" || (ioPressure === "elevated" && pressure?.disk !== "severe")
      ? ioPressure
      : pressure?.disk;
  const offline = gt`Not connected`;
  const reason = connected ? blocked : offline;
  const actionable = !current && reason === null;
  const readings = connected
    ? [
        cpu === null ? null : gt`CPU: ${{ usage: `${cpu}%` }}`,
        memory === null ? null : gt`Memory: ${{ available: formatBytes(memory) }} available`,
        disk === null ? null : gt`Disk: ${{ free: formatBytes(disk.freeBytes) }} free`,
      ].filter((reading) => reading !== null)
    : [];
  const description = [reason, ...readings].filter((part) => part !== null).join(". ");
  const rowClass = cn(
    "group/machine col-span-full grid h-6 grid-cols-subgrid items-center rounded-md text-start text-xs outline-none",
    !current && reason !== null && "text-muted-foreground/70",
    actionable && "cursor-pointer hover:bg-secondary focus-visible:bg-secondary",
    !current && "focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
  );
  const contents = (
    <>
      <span className="flex min-w-0 items-center gap-1 @min-[260px]:gap-1.5">
        <EnvironmentMachineIcon
          kind={kind}
          className="size-3 shrink-0 text-muted-foreground @min-[260px]:size-3.5"
          aria-hidden
        />
        <span dir="auto" className="truncate font-medium">
          {machine.label}
        </span>
        {current ? (
          <span
            className="size-[5px] shrink-0 rounded-full bg-success"
            role="img"
            aria-label={gt`Current machine`}
          />
        ) : null}
      </span>
      {connected ? (
        <>
          <MachineLoadCell
            value={cpu === null ? null : `${cpu}%`}
            fill={cpu}
            pressure={pressure?.cpu}
          />
          <MachineLoadCell
            value={memory === null ? null : formatBytes(memory)}
            fill={
              memory === null || sample === null
                ? null
                : percentOf(1 - memory / sample.totalMemoryBytes)
            }
            pressure={pressure?.memory}
            detail={
              memory === null ? undefined : gt`${{ available: formatBytes(memory) }} available`
            }
          />
          <MachineLoadCell
            value={disk === null ? null : formatBytes(disk.freeBytes)}
            fill={disk?.usedPercent ?? null}
            pressure={current ? diskPressure : pressure?.disk}
            detail={disk === null ? undefined : gt`${{ free: formatBytes(disk.freeBytes) }} free`}
            popup={
              current && storage !== null ? (
                <>
                  <DiskTooltip
                    storage={storage}
                    diskPressure={pressure?.disk}
                    pressureFreeBytes={pressure?.diskFreeBytes}
                  />
                  {ioPressure === "severe" || ioPressure === "elevated" ? (
                    <span className="text-muted-foreground">
                      {gt`Some tasks are waiting for disk reads or writes.`}
                    </span>
                  ) : null}
                </>
              ) : undefined
            }
          />
        </>
      ) : (
        <span className="col-span-3 truncate text-3xs/[14px] text-muted-foreground">{offline}</span>
      )}
      {actionable ? (
        <ChevronRightIcon
          className="size-3 text-muted-foreground opacity-0 group-hover/machine:opacity-100 group-focus-visible/machine:opacity-100"
          aria-hidden
        />
      ) : null}
    </>
  );

  if (current) {
    return (
      <div className={rowClass} data-machine-load-row>
        {contents}
      </div>
    );
  }
  const row = (
    <button
      type="button"
      className={rowClass}
      data-machine-load-row
      aria-disabled={reason === null ? undefined : true}
      aria-description={description || undefined}
      aria-haspopup={actionable ? "dialog" : undefined}
      aria-label={reason === null ? gt`Continue on ${{ machine: machine.label }}` : machine.label}
      onClick={
        actionable ? () => openThreadHandoffDialog(threadRef, machine.environmentId) : undefined
      }
    >
      {contents}
    </button>
  );
  return reason !== null && connected ? (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup>{reason}</TooltipPopup>
    </Tooltip>
  ) : (
    row
  );
}

function MachineLoadCell({
  value,
  fill,
  pressure,
  detail = value ?? undefined,
  popup,
}: {
  readonly value: string | null;
  readonly fill: number | null;
  readonly pressure: HostPressureLevel | undefined;
  readonly detail?: string | undefined;
  readonly popup?: ReactNode;
}) {
  const cell = (
    <span
      data-machine-load-cell
      role="img"
      aria-label={detail}
      tabIndex={popup === undefined ? undefined : 0}
      className="min-w-0 rounded-sm focus-visible:outline-1 focus-visible:outline-ring"
    >
      <span
        className="block h-[3px] overflow-hidden rounded-full bg-border group-hover/machine:hidden group-focus-visible/machine:hidden"
        aria-hidden
      >
        {fill === null ? null : (
          <span
            className={cn(
              "block h-full rounded-full",
              pressure === "severe"
                ? "bg-error"
                : pressure === "elevated"
                  ? "bg-warning"
                  : "bg-muted-foreground",
            )}
            style={{ width: `${fill}%` }}
          />
        )}
      </span>
      <span
        className={cn(
          "hidden truncate text-3xs/[12px] tabular-nums group-hover/machine:block group-focus-visible/machine:block",
          pressure === "severe" && "text-error-foreground",
          pressure === "elevated" && "text-warning-foreground",
        )}
      >
        {value ?? "-"}
      </span>
    </span>
  );
  return popup === undefined ? (
    cell
  ) : (
    <Tooltip>
      <TooltipTrigger render={cell} />
      <TooltipPopup>
        <div className="flex flex-col gap-1">{popup}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
