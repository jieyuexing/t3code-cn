import { msg, part, plural } from "gt-react-native";
import { mSource } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { machineGpuMemory } from "@t3tools/client-runtime/machine-resources";
import type { HostGpu, HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";

export function formatShare(share: number): string {
  return `${Math.round(share * 100)}%`;
}

export function machineMemoryDetail(
  snapshot: Pick<HostResourcesSnapshot, "availableMemoryBytes" | "swap">,
  resolve: MessageResolver = mSource,
): string {
  const swap = snapshot.swap;
  return [
    resolve(msg`${{ bytes: formatBytes(snapshot.availableMemoryBytes) }} available`),
    swap && swap.totalBytes > 0
      ? resolve(
          msg`swap ${{ used: formatBytes(swap.usedBytes) }} / ${{ total: formatBytes(swap.totalBytes) }}`,
        )
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Dedicated memory as used/total; a unified-memory GPU shows what its driver holds. */
export function machineGpuDetail(gpu: HostGpu, resolve: MessageResolver = mSource): string | null {
  const memory = machineGpuMemory(gpu);
  if (memory.kind === "unified")
    return resolve(msg`Unified memory · ${{ bytes: formatBytes(memory.usedBytes) }} in use`);
  if (memory.kind === "unreported" || memory.totalBytes <= 0) return null;
  return memory.usedBytes === undefined
    ? resolve(msg`${{ bytes: formatBytes(memory.totalBytes) }} memory`)
    : resolve(
        msg`${{ used: formatBytes(memory.usedBytes) }} / ${{ total: formatBytes(memory.totalBytes) }} memory`,
      );
}

export function machineCoresSummary(
  cores: ReadonlyArray<number>,
  resolve: MessageResolver = mSource,
): string {
  if (cores.length === 0) return "";
  const busiest = Math.max(...cores);
  return resolve(
    msg`${plural({ count: cores.length }, { one: part`${{ count: cores.length }} core`, other: part`${{ count: cores.length }} cores` })}, busiest ${{ percent: formatShare(busiest) }}`,
  );
}
