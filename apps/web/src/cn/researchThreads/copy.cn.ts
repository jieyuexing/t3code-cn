import type { ResearchLinkProblem } from "@t3tools/client-runtime/state/research-threads";
import { msg, part, plural, useLocale, useMessages, type M } from "gt-react";

export interface ResearchCopy {
  readonly menu: string;
  readonly view: string;
  readonly createInherit: string;
  readonly createBrief: string;
  readonly createBlank: string;
  readonly addExisting: string;
  readonly attach: string;
  readonly summarize: string;
  readonly openMain: string;
  readonly unlink: string;

  readonly rowsOf: (title: string) => string;
  /** 收起时接在 `rowsOf` 后面；`status` 是子会话里最要紧的状态。 */
  readonly rowsCollapsed: (title: string, count: number, status: string | null) => string;

  readonly createFailed: string;
  readonly openSkipped: string;
  readonly notPermitted: string;
  readonly nothingToInherit: string;
  readonly createdUnseen: string;
  readonly linkFailed: string;
  readonly listChanged: string;
  readonly undoFailed: string;
  readonly undoChanged: string;
  readonly briefSkipped: string;
  readonly briefMainChanged: string;
  readonly draftFailed: string;
  readonly draftFull: string;
  readonly unknownError: string;
  readonly linkedTo: (title: string) => string;
  readonly linkedCount: (count: number, title: string) => string;
  readonly unlinked: string;
  readonly undo: string;
  readonly dragHint: (title: string) => string;
  readonly problems: Record<ResearchLinkProblem, string>;

  readonly pickMainTitle: string;
  readonly pickMainDescription: string;
  readonly pickChildrenTitle: string;
  readonly pickChildrenDescription: (title: string) => string;
  readonly search: string;
  readonly noMatches: string;
  readonly cancel: string;
  readonly link: string;

  readonly summaryTitle: string;
  readonly summaryDescription: string;
  readonly summaryEmpty: string;
  readonly summaryRunning: string;
  readonly summarySubmit: string;
  readonly summaryDrafted: string;
  readonly summaryFailed: string;
  readonly summaryProtected: string;
  readonly summaryProtectedNote: string;

  readonly briefPrompt: (input: {
    readonly main: string;
    readonly requests: readonly string[];
    readonly answer: string | null;
  }) => string;
  readonly summaryPrompt: (
    threads: readonly { readonly reference: string; readonly running: boolean }[],
  ) => string;
}

const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const EN: Pick<ResearchCopy, "briefPrompt" | "summaryPrompt"> = {
  briefPrompt: ({ main, requests, answer }) =>
    [
      `This is a child thread of ${main}. The excerpts below are partial background. Work on the task after them here. Check the source only if a missing detail matters.`,
      ...(requests.length > 0 ? ["Recent requests:", ...requests.map(quote)] : []),
      ...(answer ? ["Latest reply:", quote(answer)] : []),
      "Task for this thread:",
    ].join("\n\n") + "\n",
  summaryPrompt: (threads) =>
    [
      "Summarize these child threads. Read each one with t3_thread_read before you write:",
      threads
        .map(
          ({ reference, running }, index) =>
            `${index + 1}. ${reference}${running ? " (still running, cover it up to now)" : ""}`,
        )
        .join("\n"),
      "Cover:\n- Agreements\n- Disagreements\n- Open questions",
      "Name the source thread for each point. If you could not read a thread, say so instead of guessing from its title.",
    ].join("\n\n"),
};

const ZH: Pick<ResearchCopy, "briefPrompt" | "summaryPrompt"> = {
  briefPrompt: ({ main, requests, answer }) =>
    [
      `这是 ${main} 的子会话。以下只摘录了主会话的部分原文，供理解背景。请在本会话直接处理摘录后的任务，缺少关键信息时再核对原文。`,
      ...(requests.length > 0 ? ["最近的要求：", ...requests.map(quote)] : []),
      ...(answer ? ["最近一次回复：", quote(answer)] : []),
      "本会话的任务：",
    ].join("\n\n") + "\n",
  summaryPrompt: (threads) =>
    [
      "请汇总下面这些子会话。先逐个用 t3_thread_read 读取实际内容，再动笔：",
      threads
        .map(
          ({ reference, running }, index) =>
            `${index + 1}. ${reference}${running ? "（仍在进行，只算截至目前的内容）" : ""}`,
        )
        .join("\n"),
      "按这三项写：\n- 共识\n- 分歧\n- 未解问题",
      "每一点都注明来自哪个子会话。有会话没读到就直接写明没读到，不要按标题推测。",
    ].join("\n\n"),
};

export function resolveResearchCopy(resolve: M, locale: string | undefined): ResearchCopy {
  const prompts = locale?.toLowerCase().startsWith("zh") ? ZH : EN;
  return {
    menu: resolve(msg("Child threads")),
    view: resolve(msg("View child threads…")),
    createInherit: resolve(msg("New with this thread's context")),
    createBrief: resolve(msg("New with a brief only")),
    createBlank: resolve(msg("New blank")),
    addExisting: resolve(msg("Add existing threads…")),
    attach: resolve(msg("Put under a main thread…")),
    summarize: resolve(msg("Summarize child threads…")),
    openMain: resolve(msg("Open main thread")),
    unlink: resolve(msg("Remove from main thread")),

    rowsOf: (title) => resolve(msg`Child threads of ${{ title }}`),
    rowsCollapsed: (title, count, status) =>
      status
        ? resolve(
            msg`Child threads of ${{ title }}: ${{ count }}, child thread status: ${{ status }}`,
          )
        : resolve(msg`Child threads of ${{ title }}: ${{ count }}`),

    createFailed: resolve(msg("Could not create the child thread")),
    openSkipped: resolve(msg("Child thread created but left closed. No draft was added.")),
    notPermitted: resolve(
      msg({
        context: "web child thread operation requires permission",
      })`This connection cannot change threads.`,
    ),
    nothingToInherit: resolve(
      msg(
        "This thread has no finished turn to inherit yet. Start blank, or try again when the turn ends.",
      ),
    ),
    createdUnseen: resolve(
      msg(
        "Child thread created. Wait for its settings to sync before sending. Any requested brief was skipped.",
      ),
    ),
    linkFailed: resolve(msg("Could not change the child thread link")),
    listChanged: resolve(msg("The thread list just changed. Choose again.")),
    undoFailed: resolve(msg("Not everything was undone")),
    undoChanged: resolve(
      msg("Some links changed elsewhere since, so they were left as they are now."),
    ),
    briefSkipped: resolve(msg("The child thread was created without the brief")),
    briefMainChanged: resolve(
      msg("The main thread changed in the meantime, so nothing was copied from it."),
    ),
    draftFailed: resolve(msg("Could not add to the draft")),
    draftFull: resolve(
      msg(
        "A message can hold up to 200 context items. Remove some, then try again. The draft was not changed.",
      ),
    ),
    unknownError: resolve(msg("An error occurred.")),
    linkedTo: (title) => resolve(msg`Child thread of “${{ title }}”`),
    linkedCount: (count, title) =>
      resolve(
        msg`${plural({ count }, { one: part`${{ count }} child thread of “${{ title }}”`, other: part`${{ count }} child threads of “${{ title }}”` })}`,
      ),
    unlinked: resolve(msg("Removed from its main thread")),
    undo: resolve(msg("Undo")),
    dragHint: (title) => resolve(msg`Link under “${{ title }}”`),
    problems: {
      self: resolve(msg("A thread cannot be its own child thread.")),
      environment: resolve(msg("Both threads must be on the same machine.")),
      unavailable: resolve(msg("Archived threads, side chats, and subagents cannot be linked.")),
      "has-children": resolve(msg("This thread has child threads of its own. Remove them first.")),
      "main-is-child": resolve(
        msg("That thread is already a child thread. Pick its main thread instead."),
      ),
      linked: resolve(msg("It is already there.")),
    },

    pickMainTitle: resolve(msg("Put under a main thread")),
    pickMainDescription: resolve(
      msg("Only the link changes. History and permissions stay as they are."),
    ),
    pickChildrenTitle: resolve(msg("Add child threads")),
    pickChildrenDescription: (title) => resolve(msg`They will list under “${{ title }}”.`),
    search: resolve(msg("Search threads")),
    noMatches: resolve(msg("No threads can be linked here")),
    cancel: resolve(msg("Cancel")),
    link: resolve(msg({ context: "verb, link a child thread" })`Link`),

    summaryTitle: resolve(msg("Summarize child threads")),
    summaryDescription: resolve(
      msg(
        "Adds a request and links to the chosen threads to this thread's draft. Nothing is sent until you send it.",
      ),
    ),
    summaryEmpty: resolve(msg("No messages yet")),
    summaryRunning: resolve(msg("Still running, up to now")),
    summarySubmit: resolve(msg("Add to draft")),
    summaryDrafted: resolve(msg("Added to the draft. Review it, then send.")),
    summaryFailed: resolve(msg("Could not summarize")),
    summaryProtected: resolve(
      msg(
        "Threads holding company material cannot be summarized here, because company data protection is not on for this thread.",
      ),
    ),
    summaryProtectedNote: resolve(msg("Company material")),

    briefPrompt: prompts.briefPrompt,
    summaryPrompt: prompts.summaryPrompt,
  };
}

export function useResearchCopy(): ResearchCopy {
  return resolveResearchCopy(useMessages(), useLocale());
}
