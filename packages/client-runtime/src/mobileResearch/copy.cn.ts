/* oxlint-disable t3code/no-untranslated-copy -- fork-only copy, kept out of upstream catalogs so syncs never conflict */
import type { ResearchLinkProblem } from "../state/researchThreads.cn.ts";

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

  readonly rowsLabel: (count: number) => string;
  readonly rowsOf: (title: string) => string;
  readonly summarizeShort: string;

  readonly createFailed: string;
  readonly nothingToInherit: string;
  readonly createdUnseen: string;
  readonly linkFailed: string;
  readonly listChanged: string;
  readonly unknownError: string;
  readonly notPermitted: string;
  readonly linkedTo: (title: string) => string;
  readonly linkedCount: (count: number, title: string) => string;
  readonly unlinked: string;
  readonly undo: string;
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
  readonly summaryProtected: string;
  readonly summarySubmit: string;
  readonly summaryDrafted: string;
  readonly draftFailed: string;
  readonly draftFull: string;
  readonly draftProtected: string;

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
  menu: "Research threads",
  createInherit: "New with this thread's context",
  createBrief: "New with a brief only",
  createBlank: "New blank",
  addExisting: "Add existing threads…",
  attach: "Put under a main thread…",
  summarize: "Summarize research…",
  openMain: "Open main thread",
  unlink: "Remove from main thread",

  rowsLabel: (count) => `Research ${count}`,
  rowsOf: (title) => `Research threads of ${title}`,
  summarizeShort: "Summarize",

  createFailed: "Could not create the research thread",
  nothingToInherit:
    "This thread has no finished turn to inherit yet. Start blank, or try again when the turn ends.",
  createdUnseen:
    "Research thread created. Wait for its settings to sync before sending. Any requested brief was skipped.",
  linkFailed: "Could not change the research link",
  listChanged: "The thread list just changed. Choose again.",
  unknownError: "An error occurred.",
  notPermitted: "This connection cannot change threads.",
  linkedTo: (title) => `Research thread of “${title}”`,
  linkedCount: (count, title) => `${count} research threads of “${title}”`,
  unlinked: "Removed from its main thread",
  undo: "Undo",
  problems: {
    self: "A thread cannot be its own research thread.",
    environment: "Both threads must be on the same machine.",
    unavailable: "Archived threads, side chats, and subagents cannot be linked.",
    "has-children": "This thread has research threads of its own. Remove them first.",
    "main-is-child": "That thread is already a research thread. Pick its main thread instead.",
    linked: "It is already there.",
  },

  pickMainTitle: "Put under a main thread",
  pickMainDescription: "Only the link changes. History and permissions stay as they are.",
  pickChildrenTitle: "Add research threads",
  pickChildrenDescription: (title) => `They will list under “${title}”.`,
  search: "Search threads",
  noMatches: "No threads can be linked here",
  cancel: "Cancel",
  link: "Link",

  summaryTitle: "Summarize research",
  summaryDescription:
    "Adds a request and links to the chosen threads to this thread's draft. Nothing is sent until you send it.",
  summaryEmpty: "No messages yet",
  summaryRunning: "Still running, up to now",
  summaryProtected: "Holds company data, and this thread is not marked for it",
  summarySubmit: "Add to draft",
  summaryDrafted: "Added to the draft. Review it, then send.",
  draftFailed: "Could not add to the draft",
  draftFull: "This draft already holds too many references. Remove some, then try again.",
  draftProtected:
    "A chosen thread holds company data, and this main thread is not marked for it. Nothing was added. Tag the main thread first, or leave that thread out.",

  briefPrompt: ({ main, requests, answer }) =>
    [
      `This is a research thread of ${main}. Below are excerpts copied from it, not a full history; read that thread if you need more.`,
      ...(requests.length > 0 ? ["Recent requests:", ...requests.map(quote)] : []),
      ...(answer ? ["Latest reply:", quote(answer)] : []),
      "What I want to research:",
    ].join("\n\n") + "\n",
  summaryPrompt: (threads) =>
    [
      "Summarize these research threads. Read each one with t3_thread_read before you write:",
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
  menu: "研究子会话",
  createInherit: "新建：继承当前上下文",
  createBrief: "新建：仅带摘要",
  createBlank: "新建：空白",
  addExisting: "关联已有会话…",
  attach: "挂到主会话…",
  summarize: "汇总研究线…",
  openMain: "打开主会话",
  unlink: "解除关联",

  rowsLabel: (count) => `研究线 ${count}`,
  rowsOf: (title) => `「${title}」的研究线`,
  summarizeShort: "汇总",

  createFailed: "没能新建研究子会话",
  nothingToInherit: "这个会话还没有已完成的回合可以继承。可以先新建空白的，或等这一轮结束再试。",
  createdUnseen: "研究子会话已创建，请等设置同步后再发送。若选择了摘要，本次未写入。",
  linkFailed: "没能修改关联",
  listChanged: "会话列表刚刚有变化，请重新选择。",
  unknownError: "发生错误。",
  notPermitted: "当前连接没有修改会话的权限。",
  linkedTo: (title) => `已挂到「${title}」下`,
  linkedCount: (count, title) => `已把 ${count} 个会话挂到「${title}」下`,
  unlinked: "已解除关联",
  undo: "撤销",
  problems: {
    self: "不能挂到自己下面。",
    environment: "两个会话必须在同一台机器上。",
    unavailable: "已归档的会话、侧聊和子代理不能关联。",
    "has-children": "这个会话自己带着研究线，先把它们解除关联。",
    "main-is-child": "对方已经是研究子会话，请选它的主会话。",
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

  summaryTitle: "汇总研究线",
  summaryDescription:
    "把汇总要求和所选会话的引用加到本会话的草稿里。你点发送之前不会发出任何内容。",
  summaryEmpty: "还没有消息",
  summaryRunning: "进行中，截至目前",
  summaryProtected: "带公司资料，本会话没有公司标记",
  summarySubmit: "加到草稿",
  summaryDrafted: "已加到草稿，确认后再发送。",
  draftFailed: "没能加到草稿",
  draftFull: "草稿里的引用已经太多，删掉一些再试。",
  draftProtected:
    "选中的研究线带公司资料，而这个主会话没有公司标记，所以什么都没加。请先给主会话加上公司标签，或不选那条研究线。",

  briefPrompt: ({ main, requests, answer }) =>
    [
      `这是围绕 ${main} 的研究子会话。下面是从主会话原文摘录的片段，不是完整历史；需要更多时请读取该会话。`,
      ...(requests.length > 0 ? ["最近的要求：", ...requests.map(quote)] : []),
      ...(answer ? ["最近一次回复：", quote(answer)] : []),
      "我想研究的问题：",
    ].join("\n\n") + "\n",
  summaryPrompt: (threads) =>
    [
      "请汇总下面这些研究线。先逐条用 t3_thread_read 读取实际内容，再动笔：",
      threads
        .map(
          ({ reference, running }, index) =>
            `${index + 1}. ${reference}${running ? "（仍在进行，只算截至目前的内容）" : ""}`,
        )
        .join("\n"),
      "按这三项写：\n- 共识\n- 分歧\n- 未解问题",
      "每一点都注明来自哪条研究线。有会话没读到就直接写明没读到，不要按标题推测。",
    ].join("\n\n"),
};

/** 两套移动界面共用，文案和网页端 `cn/researchThreads/copy.cn.ts` 一致。 */
export const researchCopy = (locale: string | undefined): ResearchCopy =>
  locale?.toLowerCase().startsWith("zh") ? ZH : EN;
