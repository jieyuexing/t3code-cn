import { useAtomValue } from "@effect/atom-react";
import { percentOf } from "@t3tools/client-runtime/host-storage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { use, useState, useSyncExternalStore } from "react";

import { isPageInView, subscribePageInView } from "../../lib/documentActivity";
import { formatBytes } from "../../lib/formatBytes";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useEnvironmentConnection } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { HiddenThreadContext } from "./backgroundThread";

const idleLoadAtom = Atom.make(AsyncResult.initial<HostResourcesSnapshot, never>()).pipe(
  Atom.withLabel("machine-load-reading:idle"),
);

export function useMachineLoadInView(): boolean {
  const hiddenThread = use(HiddenThreadContext);
  const view = useOwnerWindow();
  const inView = useSyncExternalStore(
    (listener) => subscribePageInView(listener, view),
    () => isPageInView(view),
  );
  return !hiddenThread && inView;
}

export function useMachineLoadReading(
  environmentId: EnvironmentId,
  connected: boolean,
  active: boolean,
) {
  const result = useAtomValue(
    active ? serverEnvironment.liveHostResources({ environmentId, input: {} }) : idleLoadAtom,
  );
  const sample = result._tag === "Success" ? result.value : null;
  // 断线和重连期间，查询可能暂时保留上一份成功读数。
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  return connected && sample !== staleSample ? sample : null;
}

export function HandoffMachineLoad({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const active = useMachineLoadInView();
  const { connection } = useEnvironmentConnection(environmentId);
  const reading = useMachineLoadReading(
    environmentId,
    connection?.phase === "connected",
    active && connection !== null,
  );
  if (reading === null || reading.cpuUtilization === null || reading.totalMemoryBytes === 0)
    return null;
  return (
    <span className="text-muted-foreground text-xs tabular-nums">
      {gt`CPU ${{ cpu: percentOf(reading.cpuUtilization) }}% · ${{ available: formatBytes(reading.availableMemoryBytes) }} memory available`}
    </span>
  );
}
