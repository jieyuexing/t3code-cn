import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentServerConfigsAtom } from "./threadList.ts";

let previousEnvironmentIds: ReadonlySet<EnvironmentId> = new Set();

/** 支持嵌套分组的环境。结果不变时返回同一个集合，列表不会因为其他配置变化而重算。 */
export const threadGroupNestingEnvironmentIdsAtom = Atom.make((get) => {
  const next = new Set<EnvironmentId>();
  for (const [environmentId, config] of get(environmentServerConfigsAtom)) {
    if (config.environment.capabilities.threadGroupNesting === true) next.add(environmentId);
  }
  const previous = previousEnvironmentIds;
  if (next.size === previous.size && [...next].every((id) => previous.has(id))) return previous;
  previousEnvironmentIds = next;
  return next;
});
