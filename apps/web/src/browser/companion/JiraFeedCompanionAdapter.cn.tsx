/* oxlint-disable t3code/no-untranslated-copy -- fork-only browser companion UI */
import { JIRA_TARGET } from "~/cn/jira/jiraTarget";
import { JiraFeedPanel } from "~/cn/jira/JiraFeedPanel";

import type {
  AvailableCompanionTarget,
  CompanionAdapter,
  CompanionAdapterProps,
  DirectFeedTarget,
} from "./types.cn";

/** The feeds this environment can fill: Jira shows where the server reads issues. */
export function getAvailableDirectFeedTargets(
  hasIssues: boolean,
): ReadonlyArray<AvailableCompanionTarget> {
  return hasIssues ? [{ target: JIRA_TARGET, label: "Jira" }] : [];
}

function DirectFeedCompanion(props: CompanionAdapterProps<DirectFeedTarget>) {
  if (!props.visible) return null;
  if (props.target.feedId !== JIRA_TARGET.feedId) {
    return <p className="p-3 text-sm text-muted-foreground">此类型的侧栏暂不支持。</p>;
  }
  return (
    <JiraFeedPanel
      key={props.threadRef.environmentId}
      threadRef={props.threadRef}
      tabId={props.page.tabId}
      onShowPage={props.onShowPage}
    />
  );
}

export const directFeedCompanionAdapter = {
  kind: "direct-feed",
  Render: DirectFeedCompanion,
} satisfies CompanionAdapter<DirectFeedTarget>;
