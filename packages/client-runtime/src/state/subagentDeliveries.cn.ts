import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import * as DateTime from "effect/DateTime";

import { formatSubagentDisplayTitle, subagentCardPreview } from "./subagentDisplay.ts";
import type { ThreadSubagentOverviewRow } from "./threadSubagents.ts";

export interface SubagentDelivery {
  readonly childThreadId: ThreadId;
  readonly title: string;
  readonly summary: string;
  readonly references: readonly string[];
  readonly version: string;
  readonly temporaryKey: string;
}

const MODEL_NOTE =
  /^Requested model [^;\n]+;\s*the provider reported running [^\n]+?\.(?=\s|$)\s*/i;
const EMPTY_RESULT = /^Child task (?:completed without an assistant result|ended with status\b)/i;
const NAMED_FILE =
  /\.(?:avif|c|cc|cpp|css|csv|diff|docx?|gif|go|h|heic|html?|java|jpe?g|js|jsonc?|jsx|kt|log|mdx?|mov|mp4|mjs|patch|pdf|png|pptx?|py|rb|rs|sh|sql|svg|swift|toml|ts|tsx|txt|vue|webm|webp|xlsx?|xml|ya?ml|zip)(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)?$/iu;
const REPORT_LABEL =
  /(?:报告|回执|截图|验证|测试|提交|文档|证据|\b(?:artifact|checks?|commit|evidence|report|screenshot|test(?:s| results?)?|verification)\b)/iu;
const ARTIFACT_URL =
  /\/(?:commits?|pulls?|blob|-\/merge_requests|actions\/runs|releases\/download)\/[^/?#]+/i;
const EXPLICIT_COMMIT =
  /(?:\b(?:commit(?: sha)?|sha(?:-?1)?|head)\b|提交(?:号)?)\s*[:：]?\s*`?([a-f\d]{7,40})\b/giu;
const MARKDOWN_LINK = /\[([^\]\n]+)\]\((?:<([^>\n]+)>|([^\s)]+))\)/gu;
const REFERENCE_TOKEN = /`([^`\n]+)`|([^\s`<>"'()[\]，。；、：（）]+)/gu;

function deliveryReferences(text: string): readonly string[] {
  const references = new Set<string>();
  const add = (reference: string) => {
    if (reference.length <= 512) references.add(reference);
  };
  const addTarget = (target: string, label = "") => {
    if (/^https?:\/\//i.test(target)) {
      if (ARTIFACT_URL.test(target) || REPORT_LABEL.test(label) || NAMED_FILE.test(target)) {
        add(target);
      }
    } else if (NAMED_FILE.test(target)) {
      const path = target.replace(/:\d+(?::\d+)?$/u, "");
      if (!/^[a-z][a-z\d+.-]*:/i.test(path) || /^[a-z]:[\\/]/i.test(path)) add(target);
    }
  };
  const withoutLinks = text.replace(
    MARKDOWN_LINK,
    (_, label: string, enclosed: string | undefined, plain: string | undefined) => {
      addTarget(enclosed ?? plain ?? "", label);
      return label;
    },
  );
  for (const match of withoutLinks.matchAll(EXPLICIT_COMMIT)) {
    const sha = match[1];
    if (sha !== undefined) add(sha);
  }
  for (const match of withoutLinks.matchAll(REFERENCE_TOKEN)) {
    const target = match[1] ?? match[2]?.replace(/[.,;:!?]+$/u, "");
    if (target !== undefined) addTarget(target);
  }
  return [...references].slice(0, 4);
}

export function deriveSubagentDeliveries(
  rows: readonly ThreadSubagentOverviewRow[],
): readonly SubagentDelivery[] {
  return rows.flatMap(({ active, childShell, childThreadId, status, subagent, workflowGroup }) => {
    if (
      active ||
      workflowGroup !== null ||
      status !== "completed" ||
      subagent?.status !== "completed" ||
      subagent.result === null ||
      childThreadId === null ||
      childShell === null ||
      childShell.archivedAt != null ||
      childShell.deletedAt != null ||
      childShell.activeRunId !== null ||
      childShell.activityRunStatus != null ||
      childShell.latestRunStopRequested ||
      childShell.latestRunQuiet ||
      childShell.pendingRuntimeRequest !== null ||
      childShell.handoff?.state === "departing" ||
      childShell.handoff?.state === "departed"
    ) {
      return [];
    }

    const completed = subagent.completedAt;
    // Native child threads have no runs. Their terminal state and result come from the task.
    // For app-owned tasks, acknowledging a delivery can advance updatedAt without a new result.
    const native = subagent.origin === "provider_native";
    if (native) {
      if (childShell.status !== "idle" || childShell.latestRunId !== null) return [];
    } else {
      if (childShell.status !== "completed" || !childShell.latestRunId || !completed) return [];
      if (
        [
          childShell.latestRunRequestedAt,
          childShell.latestRunStartedAt,
          childShell.latestRunCompletedAt,
          childShell.latestUserAuthoredMessageAt,
          childShell.latestVisibleMessage?.updatedAt,
        ].some((time) => time != null && DateTime.isGreaterThan(time, completed))
      )
        return [];
    }

    const result = subagent.result.trim().replace(MODEL_NOTE, "");
    if (EMPTY_RESULT.test(result)) return [];
    const summary = subagentCardPreview({ status: "completed", result });
    if (summary === null) return [];
    // Late native corrections can retain the same completion time. Persist no result text.
    const nativeKey = native ? canonicalJsonDigest([subagent.id, result]) : "";
    const referenceText = subagent.resultOmitted ? result.replace(/\S+…$/u, "") : result;
    return [
      {
        childThreadId,
        title: formatSubagentDisplayTitle(childShell.title.trim() || subagent.title?.trim() || ""),
        summary,
        references: deliveryReferences(referenceText),
        temporaryKey: completed === null ? nativeKey : "",
        version:
          completed === null
            ? ""
            : JSON.stringify([
                native ? nativeKey : subagent.id,
                childShell.latestRunId,
                DateTime.toEpochMillis(completed),
              ]),
      },
    ];
  });
}
