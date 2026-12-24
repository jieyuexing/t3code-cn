import {
  machineMemoryUsedShare,
  machineVolumeTone,
  machineVolumeUsedShare,
  withVolumesFromDisks,
} from "@t3tools/client-runtime/machine-resources";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";

export function environmentMachineMetrics(snapshot: HostResourcesSnapshot | null) {
  // The light snapshot's capacity pair is for the T3 volume the server considers most constrained.
  const capacity = snapshot?.diskTotalBytes ?? 0;
  const free = snapshot?.diskFreeBytes ?? null;
  const t3Volume =
    snapshot &&
    withVolumesFromDisks(snapshot).storage?.volumes.find(
      (volume) => volume.roles.includes("t3Home") && volume.totalBytes > 0,
    );
  const disk =
    capacity > 0 && free !== null ? { totalBytes: capacity, availableBytes: free } : t3Volume;
  const completeDisk = disk && disk.availableBytes <= disk.totalBytes ? disk : null;
  const memory =
    snapshot &&
    snapshot.totalMemoryBytes > 0 &&
    snapshot.availableMemoryBytes <= snapshot.totalMemoryBytes
      ? snapshot
      : null;
  return {
    cpu: snapshot?.cpuUtilization ?? null,
    memory: {
      used: memory && memory.totalMemoryBytes - memory.availableMemoryBytes,
      total: snapshot?.totalMemoryBytes || null,
      share: memory && machineMemoryUsedShare(memory),
    },
    disk: {
      free: completeDisk?.availableBytes ?? (disk ? null : free),
      total: disk?.totalBytes ?? (capacity > 0 ? capacity : null),
      share: completeDisk && machineVolumeUsedShare(completeDisk),
      tone: completeDisk ? machineVolumeTone(completeDisk) : ("default" as const),
    },
  };
}
