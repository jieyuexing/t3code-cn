/* oxlint-disable t3code/no-untranslated-copy -- fork-only browser companion UI */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import {
  directFeedCompanionAdapter,
  getAvailableDirectFeedTargets,
} from "./JiraFeedCompanionAdapter.cn";
import {
  getAvailablePluginViewTargets,
  pluginViewCompanionAdapter,
} from "./PluginViewCompanionAdapter.cn";
import type { AvailableCompanionTarget, CompanionAdapterProps, CompanionTarget } from "./types.cn";

/** Everything the environment can show beside a page, across all adapters. */
export function getAvailableCompanionTargets(
  environmentId: EnvironmentId,
  hasIssues: boolean,
): ReadonlyArray<AvailableCompanionTarget> {
  return [
    ...getAvailablePluginViewTargets(environmentId),
    ...getAvailableDirectFeedTargets(hasIssues),
  ];
}

export function CompanionTargetView(props: CompanionAdapterProps<CompanionTarget>) {
  const { target } = props;
  if (target.kind === "plugin-view") {
    return <pluginViewCompanionAdapter.Render {...props} target={target} />;
  }
  if (target.kind === "direct-feed") {
    return <directFeedCompanionAdapter.Render {...props} target={target} />;
  }
  return <p className="p-3 text-sm text-muted-foreground">此类型的侧栏暂不支持。</p>;
}
