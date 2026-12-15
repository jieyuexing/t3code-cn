import type { ManagedPolicySummary } from "@t3tools/contracts";
import { msg } from "gt-react";

import { mSource } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import { managedTelemetryOffMessage } from "./managedPolicy";

/**
 * fork: 本构建服务端默认不上报（`telemetryDefault.cn.ts`），上游文案却写“T3 Code 会收集”。
 * 组织策略关闭时沿用上游说法，否则换成本构建的实际默认。
 */
export function telemetryNoticeMessage(
  policy: ManagedPolicySummary | undefined,
  resolve: MessageResolver = mSource,
): string {
  return (
    managedTelemetryOffMessage(policy, resolve) ??
    resolve(
      msg`This build sends no product usage data unless T3CODE_TELEMETRY_ENABLED=true is set where the server runs.`,
    )
  );
}
