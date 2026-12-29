import { T } from "gt-react";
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
  // oxlint-disable-next-line t3code/no-untranslated-copy -- 产品名。
  return hasIssues ? [{ target: JIRA_TARGET, label: "Jira" }] : [];
}

function DirectFeedCompanion(props: CompanionAdapterProps<DirectFeedTarget>) {
  if (!props.visible) return null;
  if (props.target.feedId !== JIRA_TARGET.feedId) {
    return (
      <p className="p-3 text-sm text-muted-foreground">
        <T>This sidebar type is unsupported.</T>
      </p>
    );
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
