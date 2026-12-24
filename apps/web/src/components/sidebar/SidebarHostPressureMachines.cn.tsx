import {
  machineSummaryParts,
  withVolumesFromDisks,
} from "@t3tools/client-runtime/machine-resources";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type HostPressure } from "@t3tools/contracts/resourceTelemetry";
import { T, useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { HostPressureSuggestions } from "./SidebarHostPressureSuggestions.cn";
import type { SuggestionMachine } from "./hostPressureSuggestions.cn";

type HostPressureMachine = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly strained: boolean;
  readonly pressure: HostPressure | undefined;
};

// 只在弹层内挂载，收起时随弹层取消资源订阅。
export function HostPressureMachines(props: {
  readonly machines: ReadonlyArray<HostPressureMachine>;
  readonly suggestionSource: { environmentId: EnvironmentId; pressure: HostPressure } | undefined;
}) {
  if (props.machines.length < 2 && props.suggestionSource === undefined) return null;
  return <MachineReadings {...props} />;
}

function MachineReadings({
  machines,
  suggestionSource,
}: Parameters<typeof HostPressureMachines>[0]) {
  const gt = useGT();
  const target = (label: SuggestionMachine) => {
    if (suggestionSource === undefined) return undefined;
    const matches = machines.filter((machine) => machine.label.toLowerCase() === label);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const desktop = target("etec2037");
  const mac = target("mbp2015");
  const desktopLoad = useMachineLoad(desktop?.connected ? desktop.environmentId : null);
  const macLoad = useMachineLoad(mac?.connected ? mac.environmentId : null);
  const canUseDesktop = useEnvironmentScope(
    desktop?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const canUseMac = useEnvironmentScope(mac?.environmentId ?? null, AuthOrchestrationOperateScope);
  return (
    <>
      {machines.length >= 2 ? (
        <section className="mt-3 border-t border-border/60 pt-2">
          <p className="text-xs font-medium">
            <T>Machines</T>
          </p>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {machines.map((machine) => (
              <li key={machine.environmentId} data-host-machine={machine.environmentId}>
                <p
                  className={cn(
                    "flex min-w-0 items-center gap-1 text-xs",
                    machine.strained && "text-warning-foreground",
                  )}
                >
                  {machine.strained ? (
                    <TriangleAlertIcon className="size-3 shrink-0" aria-hidden />
                  ) : null}
                  <span className="truncate">{machine.label}</span>
                </p>
                <p className="text-2xs text-muted-foreground tabular-nums">
                  {!machine.connected ? (
                    gt`Not connected · load unavailable`
                  ) : machine.environmentId === desktop?.environmentId ? (
                    <MachineHeadroomReading load={desktopLoad} />
                  ) : machine.environmentId === mac?.environmentId ? (
                    <MachineHeadroomReading load={macLoad} />
                  ) : (
                    <MachineHeadroom environmentId={machine.environmentId} />
                  )}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {suggestionSource === undefined ? null : (
        <HostPressureSuggestions
          source={suggestionSource}
          desktop={
            desktop && {
              machine: desktop,
              canOperate: canUseDesktop && desktopLoad.canRead,
              resources: desktopLoad.resources,
            }
          }
          mac={
            mac && {
              machine: mac,
              canOperate: canUseMac && macLoad.canRead,
              resources: macLoad.resources,
            }
          }
        />
      )}
    </>
  );
}

function MachineHeadroom(props: { readonly environmentId: EnvironmentId }) {
  return <MachineHeadroomReading load={useMachineLoad(props.environmentId)} />;
}

function useMachineLoad(environmentId: EnvironmentId | null) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationReadScope);
  const resources = useEnvironmentQuery(
    environmentId !== null && canRead
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : null,
  );
  return { canRead, denied, resources };
}

function MachineHeadroomReading({ load }: { readonly load: ReturnType<typeof useMachineLoad> }) {
  const gt = useGT();
  const m = useMessages();
  const { canRead, denied, resources } = load;
  if (!canRead) return denied ? gt`No permission to read load` : gt`Loading…`;
  // 刷新失败时查询仍可能带上一次成功的数据，避免把旧读数当成当前余量。
  if (resources.error !== null) return gt`Could not read load`;
  if (resources.data === null) return gt`Loading…`;
  const parts = machineSummaryParts(withVolumesFromDisks(resources.data), m);
  if (parts === null) return gt`Not reported`;
  return parts.map((part, index) => (
    <span key={part.text}>
      {index > 0 ? " · " : null}
      <span
        className={cn(
          part.tone === "warning" && "text-warning-foreground",
          part.tone === "danger" && "text-destructive",
        )}
      >
        {part.text}
      </span>
    </span>
  ));
}
