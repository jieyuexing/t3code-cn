import * as Effect from "effect/Effect";

// fork：上游失败日志只带退出码，且探针跑在已结束的 refreshUsage span 之外，本机 trace 里留不下证据。
// 探针包进自有 span（非 routine，不被采样丢弃），失败时把退出码和 stderr 尾部记成 span 属性。
export const SPAN = "AntigravityUsage.read";

export const annotate = (exitCode: number, stderr: string) =>
  Effect.annotateCurrentSpan({
    "antigravity.usage.exitCode": exitCode,
    "antigravity.usage.stderr": stderr.trim().slice(-2000),
  });
