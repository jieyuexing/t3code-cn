import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { summarizeToolGroup } from "@t3tools/client-runtime/work-log/presentation";
import { createRef } from "react";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { liveStepDigestPref } from "../../cn/settings/displayPrefs.cn";
import type { WorkLogEntry } from "../../session-logic";
import { LiveWorkEntryTimelineRow } from "./TimelineWorkGroupRows";
import {
  type TimelineRow,
  TimelineRowCtx,
  type TimelineRowSharedState,
} from "./timelineRowContext";

const ENVIRONMENT_ID = EnvironmentId.make("environment-test");
const CREATED_AT = "2026-11-23T10:00:00.000Z";

function makeTimelineCtx(threadRef: TimelineRowSharedState["threadRef"]): TimelineRowSharedState {
  return {
    stale: false,
    pendingApprovals: new Map(),
    respondingRequestIds: [],
    canOperateThread: true,
    onRespondToApproval: undefined,
    citationRequest: null,
    onReplyToResponse: undefined,
    onCiteAssistantText: undefined,
    onAskAssistantTextInSideChat: undefined,
    listRef: createRef(),
    timestampFormat: "locale",
    readAloudEnabled: false,
    routeThreadKey: `${ENVIRONMENT_ID}:thread-test`,
    threadRef,
    markdownCwd: undefined,
    resolvedTheme: "light",
    workspaceRoot: undefined,
    skills: [],
    runs: [],
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    onRevertToTurnCount: () => {},
    onUseArtifactTemplate: () => {},
    onSendAppMessage: undefined,
    onAppFullscreenChange: () => {},
    onRunShellCommand: undefined,
    findActive: false,
    onImageExpand: () => {},
    onOpenToolDiff: undefined,
    renderHtmlRender: undefined,
    turnItemSource: undefined,
    onOpenThread: () => {},
    workflowOpening: null,
    onForkFromRun: undefined,
    onToggleTurnFold: () => {},
    onToggleAttemptFold: () => {},
    onFileOpen: () => {},
    onFileDownload: () => {},
    openPullRequest: () => {},
    onToggleWorkGroup: () => {},
    onToggleWorkEntry: () => {},
    onCancelWorktreeSetup: null,
    retryableWorkspacePreparationRunIds: new Set(),
    onRetryWorkspacePreparation: null,
    onWorktreeSetupWorkLocally: null,
    onOpenWorktreeSetupTerminal: null,
    workGroupViewState: { scrollPositions: new Map(), expandedEntries: new Set() },
  };
}

const run = (id: string, command: string): WorkLogEntry => ({
  id,
  createdAt: CREATED_AT,
  toolLifecycleStatus: "completed",
  label: "Ran command",
  tone: "tool",
  itemType: "command_execution",
  command,
});

function liveRow(): Extract<TimelineRow, { kind: "work-live" }> {
  const entries = [run("c1", "git status"), run("c2", "vp test run a.test.ts")];
  return {
    kind: "work-live",
    id: "work-live:c1",
    createdAt: CREATED_AT,
    entry: entries[1]!,
    groupedEntries: entries,
    groupId: "work-group:c1",
    expanded: false,
    active: true,
  };
}

describe("live step digest setting", () => {
  it("shows the tally under a running turn by default and hides it when turned off", async () => {
    const row = liveRow();
    const digest = summarizeToolGroup(row.groupedEntries).summary;
    expect(liveStepDigestPref.get()).toBe(true);

    await using screen = await render(
      <TimelineRowCtx value={makeTimelineCtx(null)}>
        <LiveWorkEntryTimelineRow row={row} />
      </TimelineRowCtx>,
    );
    await expect.element(screen.getByText(digest, { exact: false })).toBeVisible();

    try {
      liveStepDigestPref.set(false);
      await expect.element(screen.getByText(digest, { exact: false })).not.toBeInTheDocument();
      liveStepDigestPref.set(true);
      await expect.element(screen.getByText(digest, { exact: false })).toBeVisible();
    } finally {
      liveStepDigestPref.set(true);
    }
  });
});
