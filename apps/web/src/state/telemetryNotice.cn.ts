import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import { msg } from "gt-react";

import { mSource } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import { managedTelemetryOffMessage } from "./managedPolicy";

/**
 * fork: 本构建默认档位是 off（contracts 的 `DEFAULT_TELEMETRY_TIER`），上游文案却写“T3 Code 会收集”。
 * 组织策略或环境变量锁定关闭时沿用上游说法，否则换成本构建的实际默认。
 */
export function telemetryNoticeMessage(
  policy: ManagedPolicySummary | undefined,
  resolve: MessageResolver = mSource,
  lockedOff?: string,
): string {
  return (
    managedTelemetryOffMessage(policy, resolve) ??
    lockedOff ??
    resolve(msg`This build sends no product usage data unless you turn it on in Settings.`)
  );
}
