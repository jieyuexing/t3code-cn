import {
  machineSummaryParts,
  withVolumesFromDisks,
} from "@t3tools/client-runtime/machine-resources";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";

type HostPressureMachine = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly strained: boolean;
};

// 只在弹层内挂载，收起时随弹层取消资源订阅。
export function HostPressureMachines(props: {
  readonly machines: ReadonlyArray<HostPressureMachine>;
}) {
  const gt = useGT();
  if (props.machines.length < 2) return null;
  return (
    <section className="mt-3 border-t border-border/60 pt-2">
      <p className="text-xs font-medium">
        <T>Machines</T>
      </p>
      <ul className="mt-1.5 flex flex-col gap-1.5">
        {props.machines.map((machine) => (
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
              {machine.connected ? (
                <MachineHeadroom environmentId={machine.environmentId} />
              ) : (
                gt`Not connected · load unavailable`
              )}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MachineHeadroom(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canRead = useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(props.environmentId, AuthOrchestrationReadScope);
  if (canRead) return <MachineHeadroomReading environmentId={props.environmentId} />;
  return denied ? gt`No permission to read load` : gt`Loading…`;
}

function MachineHeadroomReading(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const resources = useEnvironmentQuery(
    serverEnvironment.liveHostResources({ environmentId: props.environmentId, input: {} }),
  );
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
