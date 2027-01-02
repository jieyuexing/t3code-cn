/**
 * fork: 手动关联的写入校验。只有一层：主会话自己不能挂着别人，子会话下面不能已有子会话。
 * 解除关联不经过这里，旧冲突随时可解。
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import { RESEARCH_TAG_PREFIX, researchTagFor } from "@t3tools/contracts/threadTags";
import * as Effect from "effect/Effect";

import { MountedCare } from "./mountedCare.cn.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export const addsResearchTag = (command: OrchestrationV2ServerCommand) =>
  command.type === "thread.tag.set" &&
  command.tagged &&
  command.tag.startsWith(RESEARCH_TAG_PREFIX);

const lastResearchTag = (tags: ReadonlyArray<string> | undefined) =>
  tags?.findLast((tag) => tag.startsWith(RESEARCH_TAG_PREFIX));

const nestingRefusal =
  "Manual associations have one level. Review the existing links before changing this association.";
const captainRefusal = "Return the thread from its captain before creating a manual association.";

/** 检查和写入要在同一把锁里，两台设备同时互挂才挡得住。 */
export const researchMountRefusal = Effect.fn("ResearchMount.refusal")(function* (
  childId: ThreadId,
  tag: string,
) {
  const care = yield* MountedCare;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const live = new Map((yield* care.liveThreadIds).map((id) => [researchTagFor(id), id]));
  const mainId = live.get(tag);
  // 指向查不到或已归档会话的标签此刻不形成关系，照旧保存；以后由读取规则判断。
  if (mainId === undefined) return null;
  // 从组长新建并挂载时，子会话还没有投影。
  const child = yield* projections.findThread(childId);
  if (child?.takenOver != null) return captainRefusal;
  if (mainId === childId) return nestingRefusal;
  const main = yield* projections.getThread(mainId);
  if (main.takenOver != null) return captainRefusal;
  const parentTag = lastResearchTag(main.tags);
  if (parentTag !== undefined && live.has(parentTag)) return nestingRefusal;
  const childTag = researchTagFor(childId);
  for (const id of yield* care.mountedThreadIds(childTag)) {
    const follower = yield* projections.getThread(id);
    if (isListedThreadLineage(follower.lineage) && lastResearchTag(follower.tags) === childTag) {
      return nestingRefusal;
    }
  }
  return null;
});

/**
 * 返回当前仍有效的手动关联冲突说明；没有有效关系时为 null。
 * 指向缺失/归档会话或自挂的旧标签不算有效关系，不困住合法移交与恢复。
 */
export const manualMountConflict = Effect.fn("ResearchMount.manualMountConflict")(function* (
  thread: Pick<OrchestrationV2AppThread, "id" | "tags">,
) {
  const care = yield* MountedCare;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const live = new Map((yield* care.liveThreadIds).map((id) => [researchTagFor(id), id]));
  const parentTag = lastResearchTag(thread.tags);
  if (parentTag !== undefined) {
    const parentId = live.get(parentTag);
    if (parentId !== undefined && parentId !== thread.id) {
      const parent = yield* projections.findThread(parentId);
      if (parent !== null && isListedThreadLineage(parent.lineage)) {
        return "This thread is manually mounted under another thread. Remove that manual association before handing it over to a captain.";
      }
    }
  }
  const ownTag = researchTagFor(thread.id);
  for (const id of yield* care.mountedThreadIds(ownTag)) {
    if (id === thread.id) continue;
    const follower = yield* projections.getThread(id);
    if (
      follower.archivedAt === null &&
      follower.deletedAt === null &&
      isListedThreadLineage(follower.lineage) &&
      lastResearchTag(follower.tags) === ownTag
    ) {
      return "This thread has manually mounted sessions under it. Remove those manual associations before handing it over to a captain.";
    }
  }
  return null;
});
