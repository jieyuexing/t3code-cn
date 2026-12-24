import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";

import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { usePrimaryEnvironment } from "~/state/environments";
import { EnvironmentRow, EnvironmentTransportLabel } from "./EnvironmentRow";
import { MachineDiagnosticsButton } from "./MachineDiagnosticsDialog.cn";
import { EnvironmentDockerStatus } from "./EnvironmentDockerStatus.cn";
import { EnvironmentMachineSummary } from "./EnvironmentMachineSummary";

export function EnvironmentListMachineStatus({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  return (
    <div className="space-y-1.5 not-empty:mt-2">
      <EnvironmentMachineSummary environmentId={environmentId} layout="meters" />
      <EnvironmentDockerStatus environmentId={environmentId} environmentLabel={environmentLabel} />
    </div>
  );
}

// SavedEnvironmentRows 只包含远端，列表里的主环境需要单独显示。
export function PrimaryEnvironmentStatus() {
  const primaryEnvironment = usePrimaryEnvironment();
  if (!primaryEnvironment?.entry.enabled || isLocalEnvironmentDisabled()) return null;
  return (
    <EnvironmentRow
      key={primaryEnvironment.environmentId}
      kind={resolveEnvironmentMachineKind(primaryEnvironment.serverConfig)}
      label={primaryEnvironment.label}
      subtitle={<EnvironmentTransportLabel environment={primaryEnvironment} />}
      detail={
        primaryEnvironment.connection.phase === "connected" ? (
          <EnvironmentListMachineStatus
            environmentId={primaryEnvironment.environmentId}
            environmentLabel={primaryEnvironment.label}
          />
        ) : null
      }
    >
      <MachineDiagnosticsButton environmentId={primaryEnvironment.environmentId} />
    </EnvironmentRow>
  );
}
