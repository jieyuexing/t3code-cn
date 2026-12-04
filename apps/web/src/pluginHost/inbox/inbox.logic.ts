import type { EnvironmentId } from "@t3tools/contracts";

import type { NeedsYouEntry, NeedsYouKind } from "../needsYou/needsYou.logic";

export type InboxTab = "all" | "etech" | "gtd";

export const INBOX_TABS: ReadonlyArray<InboxTab> = ["all", "etech", "gtd"];

export const INBOX_TAB_LABELS: Readonly<Record<InboxTab, string>> = {
  all: "全部",
  etech: "ETECH",
  gtd: "GTD",
};

export const INBOX_KIND_LABELS: Readonly<Record<NeedsYouKind, string>> = {
  reply: "待决",
  approval: "审批",
  question: "提问",
  request: "待决",
  failed: "失败",
};

const ETECH_CLUE_PATTERN =
  /(?<![a-z0-9])(?:gwh|nsnet|etech|telin|tet|tei|gofcat|glgs|osn|work|redmine|sharepoint|costman|weblogic|eclipse)(?![a-z0-9])|(?<![a-z0-9])sir#/i;

/** Whether a needs-you thread belongs to ETECH / company work based on its title or project name. */
export function isEtechEntry(entry: NeedsYouEntry): boolean {
  const candidates = [entry.thread.title, entry.thread.project];
  return candidates.some(
    (value) => typeof value === "string" && value !== "" && ETECH_CLUE_PATTERN.test(value),
  );
}

/** Filters pending triage entries for the active inbox bucket tab. */
export function filterInboxEntries(
  entries: ReadonlyArray<NeedsYouEntry>,
  tab: InboxTab,
): ReadonlyArray<NeedsYouEntry> {
  if (tab === "all") return entries;
  if (tab === "etech") return entries.filter(isEtechEntry);
  return [];
}

/** Keeps the current selection if still listed, else falls back to the first visible entry. */
export function resolveSelectedThreadId(
  entries: ReadonlyArray<NeedsYouEntry>,
  currentId: string | null,
): string | null {
  if (entries.length === 0) return null;
  if (currentId !== null && entries.some((entry) => entry.thread.threadId === currentId)) {
    return currentId;
  }
  return entries[0]!.thread.threadId;
}

/** Picks the neighbor thread to select right after handling or removing `removedId`. */
export function nextThreadIdAfterRemoval(
  entries: ReadonlyArray<NeedsYouEntry>,
  removedId: string,
): string | null {
  const index = entries.findIndex((entry) => entry.thread.threadId === removedId);
  if (index === -1) return entries[0]?.thread.threadId ?? null;
  return entries[index + 1]?.thread.threadId ?? entries[index - 1]?.thread.threadId ?? null;
}

/** Moves the current selection forward or backward within the visible triage list. */
export function stepSelectedThreadId(
  entries: ReadonlyArray<NeedsYouEntry>,
  currentId: string | null,
  delta: 1 | -1,
): string | null {
  if (entries.length === 0) return null;
  const index =
    currentId === null ? -1 : entries.findIndex((entry) => entry.thread.threadId === currentId);
  if (index === -1) return entries[0]!.thread.threadId;
  const nextIndex = Math.min(entries.length - 1, Math.max(0, index + delta));
  return entries[nextIndex]!.thread.threadId;
}

export type InboxShortcutAction = "next" | "prev" | "primary" | "snooze" | "settle" | "open";

export interface InboxShortcutEventLike {
  readonly key: string;
  readonly defaultPrevented?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly target: EventTarget | null;
}

type TargetLike = {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly closest?: (selector: string) => unknown;
  readonly getAttribute?: (name: string) => string | null;
};

function isEditableOrSideChatTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const node = target as TargetLike;
  const tag = node.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable === true) return true;
  if (node.getAttribute?.("contenteditable") === "true") return true;
  if (typeof node.closest === "function") {
    if (node.closest('[contenteditable="true"], [contenteditable=""]') !== null) return true;
    if (node.closest("[data-side-chat-pane]") !== null) return true;
    if (node.closest('[role="dialog"], [aria-modal="true"], [data-slot$="popup"]') !== null) {
      return true;
    }
  }
  return false;
}

/** Parses single-key triage shortcuts unless focus is inside an input, editor, modal, or embedded chat pane. */
export function inboxShortcutAction(event: InboxShortcutEventLike): InboxShortcutAction | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  ) {
    return null;
  }
  if (isEditableOrSideChatTarget(event.target)) return null;
  switch (event.key) {
    case "j":
    case "J":
    case "ArrowDown":
      return "next";
    case "k":
    case "K":
    case "ArrowUp":
      return "prev";
    case "1":
      return "primary";
    case "h":
    case "H":
      return "snooze";
    case "e":
    case "E":
      return "settle";
    case "o":
    case "O":
      return "open";
    default:
      return null;
  }
}

export interface InboxProjectLike {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string | null;
}

/** Picks the environment's universe root project cwd for GTD, falling back to the first project with a root. */
export function resolveInboxGtdCwd(
  projects: ReadonlyArray<InboxProjectLike>,
  environmentId: EnvironmentId | null,
): string | null {
  if (environmentId === null) return null;
  const scoped = projects.filter(
    (project) =>
      project.environmentId === environmentId &&
      typeof project.workspaceRoot === "string" &&
      project.workspaceRoot.length > 0,
  );
  const exactUniverse = scoped.find((project) => {
    const normalized = project.workspaceRoot!.replace(/[\\/]+$/, "");
    return (
      normalized.endsWith("/jieyuexing-universe") || normalized.endsWith("\\jieyuexing-universe")
    );
  });
  if (exactUniverse) return exactUniverse.workspaceRoot!;
  const containingUniverse = scoped.find((project) =>
    project.workspaceRoot!.includes("jieyuexing-universe"),
  );
  if (containingUniverse) return containingUniverse.workspaceRoot!;
  return scoped[0]?.workspaceRoot ?? null;
}
