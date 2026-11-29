import { describe, expect, it } from "vite-plus/test";

import { diskSpaceLevel } from "./diskSpace.ts";

const GiB = 1024 ** 3;
const disk = (availableGiB: number, totalGiB = 4_000) => ({
  availableBytes: availableGiB * GiB,
  totalBytes: totalGiB * GiB,
});

describe("diskSpaceLevel", () => {
  it.each([
    // 96% used, yet 160 GiB free is plenty.
    { volume: disk(160), level: "ok" },
    { volume: disk(15), level: "low" },
    { volume: disk(4), level: "critical" },
    // A 16 GiB volume scales the floors down to its size.
    { volume: disk(4, 16), level: "ok" },
    { volume: disk(2, 16), level: "low" },
    { volume: disk(0.5, 16), level: "critical" },
    { volume: { availableBytes: 0, totalBytes: 0 }, level: "ok" },
  ] as const)("$volume.availableBytes of $volume.totalBytes is $level", ({ volume, level }) => {
    expect(diskSpaceLevel(volume)).toBe(level);
  });
});
