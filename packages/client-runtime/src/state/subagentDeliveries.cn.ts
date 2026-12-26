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

type SubagentRecord = NonNullable<ThreadSubagentOverviewRow["subagent"]>;

interface CachedSubagentDerivation {
  readonly id: SubagentRecord["id"];
  readonly origin: SubagentRecord["origin"];
  readonly result: string;
  readonly resultOmitted: SubagentRecord["resultOmitted"];
  readonly value: {
    readonly summary: string;
    readonly references: readonly string[];
    readonly nativeKey: string;
  } | null;
}

// 弱引用缓存绑定到 subagent 快照对象：同 ID 替换或会话回收后正文随对象一并释放。
const derivationCache = new WeakMap<SubagentRecord, CachedSubagentDerivation>();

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
      if (references.size < 4) addTarget(enclosed ?? plain ?? "", label);
      return label;
    },
  );
  if (references.size >= 4) return [...references];
  // 复用 matchAll 避免修改模块级正则的 lastIndex；凑满 4 条唯一有效引用后提前结束。
  for (const match of withoutLinks.matchAll(EXPLICIT_COMMIT)) {
    const sha = match[1];
    if (sha !== undefined) {
      add(sha);
      if (references.size >= 4) return [...references];
    }
  }
  for (const match of withoutLinks.matchAll(REFERENCE_TOKEN)) {
    const target = match[1] ?? match[2]?.replace(/[.,;:!?]+$/u, "");
    if (target !== undefined) {
      addTarget(target);
      if (references.size >= 4) return [...references];
    }
  }
  return [...references];
}

function deriveSubagentResult(subagent: SubagentRecord, rawResult: string) {
  const cached = derivationCache.get(subagent);
  if (
    cached !== undefined &&
    cached.id === subagent.id &&
    cached.origin === subagent.origin &&
    cached.result === rawResult &&
    cached.resultOmitted === subagent.resultOmitted
  ) {
    return cached.value;
  }
  const result = rawResult.trim().replace(MODEL_NOTE, "");
  let value: CachedSubagentDerivation["value"] = null;
  if (!EMPTY_RESULT.test(result)) {
    const summary = subagentCardPreview({ status: "completed", result });
    if (summary !== null) {
      // Late native corrections can retain the same completion time. Persist no result text.
      const nativeKey =
        subagent.origin === "provider_native" ? canonicalJsonDigest([subagent.id, result]) : "";
      const referenceText = subagent.resultOmitted ? result.replace(/\S+…$/u, "") : result;
      value = {
        summary,
        references: deliveryReferences(referenceText),
        nativeKey,
      };
    }
  }
  derivationCache.set(subagent, {
    id: subagent.id,
    origin: subagent.origin,
    result: rawResult,
    resultOmitted: subagent.resultOmitted,
    value,
  });
  return value;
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

    const derived = deriveSubagentResult(subagent, subagent.result);
    if (derived === null) return [];
    return [
      {
        childThreadId,
        title: formatSubagentDisplayTitle(childShell.title.trim() || subagent.title?.trim() || ""),
        summary: derived.summary,
        references: derived.references,
        temporaryKey: completed === null ? derived.nativeKey : "",
        version:
          completed === null
            ? ""
            : JSON.stringify([
                native ? derived.nativeKey : subagent.id,
                childShell.latestRunId,
                DateTime.toEpochMillis(completed),
              ]),
      },
    ];
  });
}
