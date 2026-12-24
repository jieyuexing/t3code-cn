import type { MachineVolumeTone } from "@t3tools/client-runtime/machine-resources";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";

import { useEnvironmentStatusCopy } from "../../cn/settings/environmentStatusCopy.cn";
import { formatBytes, formatFixed } from "../../lib/formatBytes";
import { UsageBar } from "./MachineResourceWidgets.cn";
import { environmentMachineMetrics } from "./environmentMachineMetrics.cn";

export function EnvironmentMachineMeters({
  snapshot,
}: {
  readonly snapshot: HostResourcesSnapshot | null;
}) {
  const copy = useEnvironmentStatusCopy();
  const { cpu, memory, disk } = environmentMachineMetrics(snapshot);
  const cpuValue = cpu === null ? copy.notReported : percent(cpu);
  const memoryValue =
    memory.total === null
      ? copy.notReported
      : memory.used === null
        ? copy.capacity(formatBytes(memory.total))
        : `${formatBytes(memory.used)} / ${formatBytes(memory.total)}`;
  const diskValue =
    disk.free === null
      ? disk.total === null
        ? copy.notReported
        : copy.capacity(formatBytes(disk.total))
      : disk.total === null
        ? copy.diskFree(formatBytes(disk.free))
        : copy.diskFreeOf(formatBytes(disk.free), formatBytes(disk.total));
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-x-4 gap-y-2">
      <MachineMeter label={copy.cpu} value={cpuValue} share={cpu} />
      <MachineMeter label={copy.memory} value={memoryValue} share={memory.share} />
      <MachineMeter
        label={copy.disk}
        value={diskValue}
        share={disk.share}
        tone={disk.tone}
        valueText={
          disk.share === null ? diskValue : `${copy.diskUsed(percent(disk.share))}, ${diskValue}`
        }
      />
    </div>
  );
}

const percent = (share: number) => `${formatFixed(share * 100, 0)}%`;

function MachineMeter({
  label,
  value,
  share,
  tone = "default",
  valueText = value,
}: {
  readonly label: string;
  readonly value: string;
  readonly share: number | null;
  readonly tone?: MachineVolumeTone;
  readonly valueText?: string;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="text-foreground tabular-nums">{value}</span>
      </div>
      {share === null ? null : (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
          aria-valuetext={valueText}
        >
          <UsageBar share={share} tone={tone} />
        </div>
      )}
    </div>
  );
}
