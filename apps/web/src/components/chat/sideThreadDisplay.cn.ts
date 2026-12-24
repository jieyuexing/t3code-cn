import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";

export type ThreadDisplaySource =
  | (Pick<OrchestrationV2AppThread, "title" | "lineage"> &
      Partial<Pick<OrchestrationV2AppThread, "creationSource">>)
  | null
  | undefined;

export function isSubagentSideThread(thread: Parameters<typeof sideThreadKindOf>[0]): boolean {
  const kind = sideThreadKindOf(thread);
  return kind === "subagent" || kind === "provider-subagent";
}

export function resolveThreadSurfaceTitle(thread: ThreadDisplaySource, fallback: string): string {
  if (!thread) return fallback;
  return isSubagentSideThread(thread) ? formatSubagentDisplayTitle(thread.title) : thread.title;
}
