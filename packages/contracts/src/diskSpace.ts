import * as Schema from "effect/Schema";

export const DiskSpaceLevel = Schema.Literals(["ok", "low", "critical"]);
export type DiskSpaceLevel = typeof DiskSpaceLevel.Type;

const GiB = 1024 ** 3;

/**
 * Judged on space the server's user can still write, not percent used: ext4 reserves blocks for
 * root, and 5% of a large disk is still plenty. Small volumes scale the floors down.
 */
export function diskSpaceLevel(
  volume: { readonly availableBytes: number; readonly totalBytes: number },
  margin = 1,
): DiskSpaceLevel {
  if (volume.totalBytes <= 0) return "ok";
  if (volume.availableBytes < Math.min(5 * GiB, volume.totalBytes * 0.05) * margin) {
    return "critical";
  }
  if (volume.availableBytes < Math.min(20 * GiB, volume.totalBytes * 0.15) * margin) return "low";
  return "ok";
}
