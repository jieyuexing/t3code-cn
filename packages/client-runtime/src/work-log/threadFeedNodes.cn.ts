import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";

// 消息列表只靠节点给行找 attempt，而每次工具开始、结束都会换掉节点数组。旧节点的
// `parentNodeId`、`rootNodeId` 没变，新节点也没被旧行或旧节点提前引用时，缓存结果仍成立。
export function nodesKeepAttempts(
  build: {
    readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode> | undefined;
    readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  },
  nodes: ReadonlyArray<OrchestrationV2ExecutionNode> | undefined,
): boolean {
  const before = build.nodes;
  if (before === nodes) return true;
  if (before === undefined || nodes === undefined || nodes.length < before.length) return false;
  for (let index = 0; index < before.length; index += 1) {
    const old = before[index]!;
    const node = nodes[index]!;
    if (
      old !== node &&
      (old.id !== node.id ||
        old.parentNodeId !== node.parentNodeId ||
        old.rootNodeId !== node.rootNodeId)
    ) {
      return false;
    }
  }
  if (nodes.length === before.length) return true;
  const added = new Set<string | null>(nodes.slice(before.length).map((node) => node.id));
  return (
    !before.some((node) => added.has(node.parentNodeId)) &&
    !build.rows.some((row) => added.has(row.item.nodeId))
  );
}
