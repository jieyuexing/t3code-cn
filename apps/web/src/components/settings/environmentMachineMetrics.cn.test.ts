import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { expect, it } from "vite-plus/test";

import { environmentMachineMetrics } from "./environmentMachineMetrics.cn";

const GiB = 1024 ** 3;
const base: HostResourcesSnapshot = {
  sampledAt: 1,
  cpuCount: 0,
  cpuUtilization: null,
  totalMemoryBytes: 0,
  availableMemoryBytes: 0,
};

it("shows the server-selected T3 volume instead of the largest mounted disk", () => {
  const metrics = environmentMachineMetrics({
    ...base,
    cpuUtilization: 0,
    totalMemoryBytes: 16 * GiB,
    availableMemoryBytes: 0,
    diskTotalBytes: 100 * GiB,
    diskFreeBytes: 0,
    disks: [{ mount: "/", freeBytes: 512 * GiB, totalBytes: 1024 * GiB, isT3Storage: true }],
  });
  expect(metrics).toEqual({
    cpu: 0,
    memory: { used: 16 * GiB, total: 16 * GiB, share: 1 },
    disk: { free: 0, total: 100 * GiB, share: 1, tone: "danger" },
  });
});

it("uses only T3-marked mounts as a fallback and keeps unreported capacity separate from zero", () => {
  const disks = [
    { mount: "/", freeBytes: 512 * GiB, totalBytes: 1024 * GiB },
    { mount: "/work", freeBytes: 32 * GiB, totalBytes: 128 * GiB, isT3Storage: true },
  ];
  expect(environmentMachineMetrics({ ...base, disks }).disk).toMatchObject({
    free: 32 * GiB,
    total: 128 * GiB,
    share: 0.75,
  });
  expect(
    environmentMachineMetrics({ ...base, disks: disks.slice(0, 1), diskFreeBytes: 0 }),
  ).toEqual({
    cpu: null,
    memory: { used: null, total: null, share: null },
    disk: { free: 0, total: null, share: null, tone: "default" },
  });
});
