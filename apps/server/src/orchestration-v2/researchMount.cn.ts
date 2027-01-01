/**
 * fork: 手动关联的写入校验。只有一层：主会话自己不能挂着别人，子会话下面不能已有子会话。
 * 解除关联不经过这里，旧冲突随时可解。
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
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

/** 检查和写入要在同一把锁里，两台设备同时互挂才挡得住。 */
export const canMountResearch = Effect.fn("ResearchMount.canMount")(function* (
  childId: ThreadId,
  tag: string,
) {
  const care = yield* MountedCare;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const live = new Map((yield* care.liveThreadIds).map((id) => [researchTagFor(id), id]));
  const mainId = live.get(tag);
  // 指向查不到或已归档会话的标签此刻不形成关系，照旧保存；以后由读取规则判断。
  if (mainId === undefined) return true;
  if (mainId === childId) return false;
  const main = yield* projections.getThread(mainId);
  const parentTag = lastResearchTag(main.tags);
  if (parentTag !== undefined && live.has(parentTag)) return false;
  const childTag = researchTagFor(childId);
  for (const id of yield* care.mountedThreadIds(childTag)) {
    const follower = yield* projections.getThread(id);
    if (isListedThreadLineage(follower.lineage) && lastResearchTag(follower.tags) === childTag) {
      return false;
    }
  }
  return true;
});
