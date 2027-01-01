import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";

export const INTERRUPTED_RESULT_RECEIVER_STATUSES = ["failed", "interrupted", "cancelled"] as const;

export function isInterruptedResultReceiver(run: OrchestrationV2Run): boolean {
  return INTERRUPTED_RESULT_RECEIVER_STATUSES.some((status) => status === run.status);
}
