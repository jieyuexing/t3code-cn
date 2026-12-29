import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { carriesCompanyData, COMPANY_MARKER_TAG } from "@t3tools/contracts/threadTags";
import * as Effect from "effect/Effect";

export const COMPANY_TAG = "ETECH";
export const COMPANY_TAG_KEY = COMPANY_TAG.toLowerCase();
export const COMPANY_GROUPED_TAG = `cn:grouped:${COMPANY_TAG_KEY}`;

/**
 * 后台标记只增不减。写归组记录、旧公司标签或旧自动标记时在同一次更新里补上它，
 * 单独写标记失败或旧客户端漏发都不丢保护。
 */
export function applyThreadTagSet(
  current: ReadonlyArray<string>,
  tag: string,
  tagged: boolean,
): ReadonlyArray<string> {
  const key = tag.trim().toLowerCase();
  if (!tagged && key === COMPANY_MARKER_TAG) return current;
  const next = tagged
    ? current.includes(tag)
      ? current
      : [...current, tag]
    : current.filter((item) => item !== tag);
  const touchesCompanyTag =
    key !== COMPANY_MARKER_TAG &&
    (key === COMPANY_GROUPED_TAG || carriesCompanyData([tag])) &&
    (tagged || current.includes(tag));
  return touchesCompanyTag && !next.some((item) => item.trim().toLowerCase() === COMPANY_MARKER_TAG)
    ? [...next, COMPANY_MARKER_TAG]
    : next;
}

/**
 * 子代理沿已存父链上溯到首个非子代理会话（含它本身），不越过分叉找来源。
 * 父记录缺失、成环或 `until` 命中即停。
 */
export const subagentAncestors =
  /* Runs inside the caller's span. */
  Effect.fnUntraced(function* <E, R>(
    thread: Pick<OrchestrationV2AppThread, "id" | "lineage">,
    findThread: (id: ThreadId) => Effect.Effect<OrchestrationV2AppThread | null, E, R>,
    until?: (ancestor: OrchestrationV2AppThread) => boolean,
  ) {
    const ancestors: Array<OrchestrationV2AppThread> = [];
    const seen = new Set([thread.id]);
    let { lineage } = thread;
    while (lineage.relationshipToParent === "subagent") {
      const parentId = lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) break;
      seen.add(parentId);
      const parent = yield* findThread(parentId);
      if (parent === null) break;
      ancestors.push(parent);
      if (until?.(parent)) break;
      lineage = parent.lineage;
    }
    return ancestors;
  });
