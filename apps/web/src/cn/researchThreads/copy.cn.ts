/* oxlint-disable t3code/no-untranslated-copy -- fork-only copy, kept out of upstream catalogs so syncs never conflict */
import type { ResearchLinkProblem } from "@t3tools/client-runtime/state/research-threads";
import { useLocale } from "gt-react";

export interface ResearchCopy {
  readonly menu: string;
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

const EN: ResearchCopy = {
  menu: "Child threads",
  createInherit: "New with this thread's context",
  createBrief: "New with a brief only",
  createBlank: "New blank",
  addExisting: "Add existing threads…",
  attach: "Put under a main thread…",
  summarize: "Summarize child threads…",
  openMain: "Open main thread",
  unlink: "Remove from main thread",

  rowsOf: (title) => `Child threads of ${title}`,
  rowsCollapsed: (title, count, status) =>
    `Child threads of ${title}: ${count}${status ? `, child thread status: ${status}` : ""}`,

  createFailed: "Could not create the child thread",
  openSkipped: "Child thread created but left closed. No draft was added.",
  notPermitted: "This connection cannot change threads.",
  nothingToInherit:
    "This thread has no finished turn to inherit yet. Start blank, or try again when the turn ends.",
  createdUnseen:
    "Child thread created. Wait for its settings to sync before sending. Any requested brief was skipped.",
  linkFailed: "Could not change the child thread link",
  listChanged: "The thread list just changed. Choose again.",
  undoFailed: "Not everything was undone",
  undoChanged: "Some links changed elsewhere since, so they were left as they are now.",
  briefSkipped: "The child thread was created without the brief",
  briefMainChanged: "The main thread changed in the meantime, so nothing was copied from it.",
  draftFailed: "Could not add to the draft",
  draftFull:
    "A message can hold up to 200 context items. Remove some, then try again. The draft was not changed.",
  unknownError: "An error occurred.",
  linkedTo: (title) => `Child thread of “${title}”`,
  linkedCount: (count, title) => `${count} child threads of “${title}”`,
  unlinked: "Removed from its main thread",
  undo: "Undo",
  dragHint: (title) => `Child thread of “${title}”`,
  problems: {
    self: "A thread cannot be its own child thread.",
    environment: "Both threads must be on the same machine.",
    unavailable: "Archived threads, side chats, and subagents cannot be linked.",
    "has-children": "This thread has child threads of its own. Remove them first.",
    "main-is-child": "That thread is already a child thread. Pick its main thread instead.",
    linked: "It is already there.",
  },

  pickMainTitle: "Put under a main thread",
  pickMainDescription: "Only the link changes. History and permissions stay as they are.",
  pickChildrenTitle: "Add child threads",
  pickChildrenDescription: (title) => `They will list under “${title}”.`,
  search: "Search threads",
  noMatches: "No threads can be linked here",
  cancel: "Cancel",
  link: "Link",

  summaryTitle: "Summarize child threads",
  summaryDescription:
    "Adds a request and links to the chosen threads to this thread's draft. Nothing is sent until you send it.",
  summaryEmpty: "No messages yet",
  summaryRunning: "Still running, up to now",
  summarySubmit: "Add to draft",
  summaryDrafted: "Added to the draft. Review it, then send.",
  summaryFailed: "Could not summarize",
  summaryProtected:
    "Some chosen threads hold company material, but this thread is not marked for it. Tag this thread ETECH first, then summarize.",
  summaryProtectedNote: "Company material",

  briefPrompt: ({ main, requests, answer }) =>
    [
      `This is a child thread of ${main}. Below are excerpts copied from it, not a full history; read that thread if you need more.`,
      ...(requests.length > 0 ? ["Recent requests:", ...requests.map(quote)] : []),
      ...(answer ? ["Latest reply:", quote(answer)] : []),
      "What I want to research:",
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

const ZH: ResearchCopy = {
  menu: "子会话",
  createInherit: "新建：继承当前上下文",
  createBrief: "新建：仅带摘要",
  createBlank: "新建：空白",
  addExisting: "关联已有会话…",
  attach: "挂到主会话…",
  summarize: "汇总子会话…",
  openMain: "打开主会话",
  unlink: "解除关联",

  rowsOf: (title) => `「${title}」的子会话`,
  rowsCollapsed: (title, count, status) =>
    `「${title}」的子会话，共 ${count} 个${status ? `，子会话状态：${status}` : ""}`,

  createFailed: "没能新建子会话",
  openSkipped: "子会话已创建，未自动打开或写入草稿。",
  notPermitted: "当前连接没有操作会话的权限。",
  nothingToInherit: "这个会话还没有已完成的回合可以继承。可以先新建空白的，或等这一轮结束再试。",
  createdUnseen: "子会话已创建，请等设置同步后再发送。若选择了摘要，本次未写入。",
  linkFailed: "没能修改关联",
  listChanged: "会话列表刚刚有变化，请重新选择。",
  undoFailed: "没有全部撤销",
  undoChanged: "有的关联之后又在别处改过，保留了现在的关联。",
  briefSkipped: "子会话已建好，但没有写入摘录",
  briefMainChanged: "主会话刚刚有变化，没有从中摘录内容。",
  draftFailed: "没能加到草稿",
  draftFull: "一条消息最多带 200 项引用和附件。请先删掉一些再试，草稿没有改动。",
  unknownError: "发生错误。",
  linkedTo: (title) => `已挂到「${title}」下`,
  linkedCount: (count, title) => `已把 ${count} 个会话挂到「${title}」下`,
  unlinked: "已解除关联",
  undo: "撤销",
  dragHint: (title) => `挂到「${title}」下`,
  problems: {
    self: "不能挂到自己下面。",
    environment: "两个会话必须在同一台机器上。",
    unavailable: "已归档的会话、侧聊和子代理不能关联。",
    "has-children": "这个会话自己带着子会话，先把它们解除关联。",
    "main-is-child": "对方已经是子会话，请选它的主会话。",
    linked: "已经在这里了。",
  },

  pickMainTitle: "挂到主会话",
  pickMainDescription: "只改关联，历史和权限保持不变。",
  pickChildrenTitle: "关联已有会话",
  pickChildrenDescription: (title) => `选中的会话会列在「${title}」下面。`,
  search: "搜索会话",
  noMatches: "没有可以关联的会话",
  cancel: "取消",
  link: "关联",

  summaryTitle: "汇总子会话",
  summaryDescription:
    "把汇总要求和所选会话的引用加到本会话的草稿里。你点发送之前不会发出任何内容。",
  summaryEmpty: "还没有消息",
  summaryRunning: "进行中，截至目前",
  summarySubmit: "加到草稿",
  summaryDrafted: "已加到草稿，确认后再发送。",
  summaryFailed: "没能汇总",
  summaryProtected:
    "选中的子会话带公司资料，本会话没有公司标记，汇总后内容就没有保护了。先给本会话打上 ETECH 标签，再汇总。",
  summaryProtectedNote: "带公司资料",

  briefPrompt: ({ main, requests, answer }) =>
    [
      `这是 ${main} 的子会话。下面是从主会话原文摘录的片段，不是完整历史；需要更多时请读取该会话。`,
      ...(requests.length > 0 ? ["最近的要求：", ...requests.map(quote)] : []),
      ...(answer ? ["最近一次回复：", quote(answer)] : []),
      "我想研究的问题：",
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

export const RESEARCH_COPY = { en: EN, zh: ZH };

export function useResearchCopy(): ResearchCopy {
  return useLocale()?.toLowerCase().startsWith("zh") ? ZH : EN;
}
