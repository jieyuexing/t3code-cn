import { mSource, msg, part, plural, type M } from "gt-i18n";
import type { ResearchLinkProblem } from "../state/researchThreads.cn.ts";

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

const localizedCopy = (resolve: M): ResearchCopy => ({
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

  rowsLabel: (count) => resolve(msg`Child threads ${{ count }}`),
  rowsOf: (title) => resolve(msg`Child threads of ${{ title }}`),
  summarizeShort: resolve(msg({ context: "verb, summarize child threads" })`Summarize`),

  createFailed: resolve(msg("Could not create the child thread")),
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
  unknownError: resolve(msg("An error occurred.")),
  notPermitted: resolve(
    msg({
      context: "child thread operation requires permission",
    })`This connection cannot change threads.`,
  ),
  linkedTo: (title) => resolve(msg`Child thread of “${{ title }}”`),
  linkedCount: (count, title) =>
    resolve(
      msg`${plural({ count }, { one: part`${{ count }} child thread of “${{ title }}”`, other: part`${{ count }} child threads of “${{ title }}”` })}`,
    ),
  unlinked: resolve(msg("Removed from its main thread")),
  undo: resolve(msg("Undo")),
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
  summaryProtected: resolve(msg("Holds company data, and this thread is not marked for it")),
  summarySubmit: resolve(msg("Add to draft")),
  summaryDrafted: resolve(msg("Added to the draft. Review it, then send.")),
  draftFailed: resolve(msg("Could not add to the draft")),
  draftFull: resolve(
    msg("This draft already holds too many references. Remove some, then try again."),
  ),
  draftProtected: resolve(
    msg(
      "A chosen thread holds company data, and this main thread is not marked for it. Nothing was added. Leave that thread out.",
    ),
  ),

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
});

// Nitro 的旧调用入口和中文提示词沿用原文。
/* oxlint-disable t3code/no-untranslated-copy -- Nitro 旧调用与发给模型的中文提示词。 */
const ZH: ResearchCopy = {
  menu: "子会话",
  view: "查看子会话…",
  createInherit: "新建：继承当前上下文",
  createBrief: "新建：仅带摘要",
  createBlank: "新建：空白",
  addExisting: "关联已有会话…",
  attach: "挂到主会话…",
  summarize: "汇总子会话…",
  openMain: "打开主会话",
  unlink: "解除关联",

  rowsLabel: (count) => `子会话 ${count}`,
  rowsOf: (title) => `「${title}」的子会话`,
  summarizeShort: "汇总",

  createFailed: "没能新建子会话",
  nothingToInherit: "这个会话还没有已完成的回合可以继承。可以先新建空白的，或等这一轮结束再试。",
  createdUnseen: "子会话已创建，请等设置同步后再发送。若选择了摘要，本次未写入。",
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
  summaryProtected: "带公司资料，本会话没有公司标记",
  summarySubmit: "加到草稿",
  summaryDrafted: "已加到草稿，确认后再发送。",
  draftFailed: "没能加到草稿",
  draftFull: "草稿里的引用已经太多，删掉一些再试。",
  draftProtected:
    "选中的子会话带公司资料，而这个主会话没有公司标记，所以什么都没加。请不要选那个子会话。",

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

/** 两套移动界面共用，文案和网页端 `cn/researchThreads/copy.cn.ts` 一致。 */
export function researchCopy(locale: string | undefined, resolve?: M): ResearchCopy {
  const chinese = locale?.toLowerCase().startsWith("zh") ?? false;
  if (resolve === undefined && chinese) return ZH;
  const copy = localizedCopy(resolve ?? mSource);
  return chinese ? { ...copy, briefPrompt: ZH.briefPrompt, summaryPrompt: ZH.summaryPrompt } : copy;
}
