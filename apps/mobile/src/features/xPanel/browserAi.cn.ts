import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { researchActions } from "../research/mobileResearch.cn";
import { watchShownPage } from "../threads/threadForkNavigation";
import { buildQuoteContext, type BrowserAiPreset, type PageQuote } from "./browserQuote.cn";

import {
  buildVideoDirectionPrompt,
  formatVideoQuotePayload,
  type ActiveVideoContext,
  type VideoDiscussionDirection,
  type VideoDiscussionRecord,
} from "./videoDiscussion.cn";
import { recordVideoDiscussionDraft, touchVideoDiscussion } from "./videoDiscussionStore.cn";

export type QuoteTarget =
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "new"; readonly environmentId: EnvironmentId; readonly projectId: ProjectId };

/** 在某条会话下面新建子会话再写引文。 */
export interface ChildQuoteTarget {
  readonly kind: "child";
  readonly main: EnvironmentThreadShell;
}

/** 引文写进目标会话的输入框末尾，预置指令接在后面；只写草稿，从不发送。 */
export async function deliverQuoteToDraft(
  quote: PageQuote,
  preset: BrowserAiPreset | null,
  target: QuoteTarget,
  promptOverride?: string,
): Promise<string> {
  await waitForComposerDraftsLoaded();
  const draftKey =
    target.kind === "thread"
      ? scopedThreadKey(target.environmentId, target.threadId)
      : createNewTaskDraft({ environmentId: target.environmentId, projectId: target.projectId });
  return appendQuoteToDraftKey(draftKey, quote, promptOverride ?? preset?.prompt ?? null);
}

/** 记下此刻的页面和弹层，返回的函数说明两样是不是都没换过。 */
export function watchAiPanel(sheetChanges: { readonly current: number }): () => boolean {
  const opened = sheetChanges.current;
  const samePage = watchShownPage();
  return () => sheetChanges.current === opened && samePage();
}

export interface ChildQuotePanel {
  /** 页面和面板都还是点按钮时那个。 */
  readonly stillHere: () => boolean;
  /** 引文已经取到，面板可以关了。 */
  readonly unlock: () => void;
  /** 进行中的新建数增减，面板据此显示进度。 */
  readonly progress: (change: 1 | -1) => void;
}

/**
 * 引文取到之后：在 `main` 下新建空白子会话，引文写进它的输入框后打开，不发送。
 * 返回 true 表示面板该关了；没建成、没写进去或用户已经离开时返回 false。
 */
export async function deliverQuoteToChildThread(
  quote: PageQuote,
  preset: BrowserAiPreset | null,
  main: EnvironmentThreadShell,
  panel: ChildQuotePanel,
): Promise<boolean> {
  panel.unlock();
  if (!panel.stillHere()) return false;
  panel.progress(1);
  // 打开子会话本身就换了页面，关不关面板按打开前那一刻的判断。
  let stayed: boolean | undefined;
  try {
    const child = await researchActions.create(main, "blank", {
      write: (ref) => deliverQuoteToDraft(quote, preset, { kind: "thread", ...ref }),
      stillHere: () => (stayed = panel.stillHere()),
      busy: "这条会话下的子会话还在新建中，这次没有再建。",
      unwritten: "子会话已建好，但引文没写进去。回到 AI 面板，点那条子会话本身就能再写。",
      unseen: "子会话已建好，引文在它的输入框里。等设置同步后再打开发送。",
    });
    return child !== undefined && (stayed ?? panel.stillHere());
  } finally {
    panel.progress(-1);
  }
}

export function appendQuoteToDraftKey(
  draftKey: string,
  quote: PageQuote,
  promptText: string | null,
): string {
  const record = buildQuoteContext(quote, uuidv4());
  const draft = getComposerDraftSnapshot(draftKey);
  const separator = draft.text.length > 0 && !draft.text.endsWith("\n") ? "\n" : "";
  const inserted = insertComposerDraftContext(
    draftKey,
    {
      text: `${separator}${formatComposerContextReference(record)}\n`,
      context: { version: 1, records: [record] },
    },
    { text: draft.text, start: draft.text.length, end: draft.text.length },
  );
  if (!inserted) throw new Error("这个会话的输入框里引用太多了，先删掉一些再试。");
  if (promptText !== null && promptText.length > 0) {
    setComposerDraftText(draftKey, `${getComposerDraftSnapshot(draftKey).text}${promptText}`);
  }
  return draftKey;
}

export function buildVideoPageQuote(video: ActiveVideoContext): PageQuote {
  const payload = formatVideoQuotePayload(video);
  return {
    kind: "video",
    title: payload.title,
    url: payload.url,
    text: payload.text,
    sourceLabel: payload.rangeLabel,
  };
}

/** 为当前视频新建独立陪读草稿并写入引用与方向提示词；只写草稿，从不自动发送。 */
export async function createVideoDiscussionDraft(input: {
  readonly video: ActiveVideoContext;
  readonly direction: VideoDiscussionDirection;
  readonly customDirection?: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}): Promise<VideoDiscussionRecord> {
  const quote = buildVideoPageQuote(input.video);
  const prompt = buildVideoDirectionPrompt(input.direction, input.customDirection);
  const draftKey = await deliverQuoteToDraft(
    quote,
    null,
    { kind: "new", environmentId: input.environmentId, projectId: input.projectId },
    prompt,
  );
  return recordVideoDiscussionDraft({
    id: uuidv4(),
    video: input.video,
    direction: input.direction,
    customDirection: input.customDirection,
    draftKey,
  });
}

/** 向已有的视频陪读草稿或会话追加当前进度引用；只写草稿，从不自动发送。 */
export async function appendVideoQuoteToDiscussion(
  discussion: VideoDiscussionRecord,
  video: ActiveVideoContext,
): Promise<string> {
  await waitForComposerDraftsLoaded();
  const draftKey =
    discussion.environmentId !== undefined && discussion.threadId !== undefined
      ? scopedThreadKey(discussion.environmentId, discussion.threadId)
      : discussion.draftKey;
  if (!draftKey) throw new Error("找不到对应的陪读草稿或会话。");
  appendQuoteToDraftKey(draftKey, buildVideoPageQuote(video), null);
  touchVideoDiscussion(discussion.id, video.currentTime);
  return draftKey;
}
