import { msg, type M } from "gt-react-native";
import { translatableError } from "@t3tools/client-runtime/errors";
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

/**
 * 先关面板，再在 `main` 下后台新建空白子会话，引文写进它的输入框。不发送也不跳转，建好后由提示里的
 * 「打开」过去。`takeQuote` 在占住 `main` 之后才调用；返回 null 就不新建。
 */
export async function deliverQuoteToChildThread(
  preset: BrowserAiPreset | null,
  main: EnvironmentThreadShell,
  screen: {
    readonly closePanel: () => void;
    readonly takeQuote: () => Promise<PageQuote | null>;
  },
  m: M,
): Promise<void> {
  screen.closePanel();
  await researchActions.create(main, "blank", {
    prepare: async () => {
      const quote = await screen.takeQuote();
      return quote && ((ref) => deliverQuoteToDraft(quote, preset, { kind: "thread", ...ref }));
    },
    busy: m(msg("A child thread is already being created under this thread.")),
    unwritten: m(
      msg(
        "The child thread was created, but the quote couldn’t be added. Open the AI panel and tap the child thread to try again.",
      ),
    ),
    unseen: m(
      msg(
        "The child thread was created with the quote in its composer. Wait for settings to sync before you open it and send.",
      ),
    ),
    ready: m(msg`Child thread created under “${{ title: main.title }}”`),
    open: m(msg({ context: "verb, opens a destination" })`Open`),
  });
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
  if (!inserted)
    throw translatableError(
      msg("This thread’s composer has too many quotes. Remove some and try again."),
    );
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
  if (!draftKey)
    throw translatableError(msg("Couldn’t find the video discussion draft or thread."));
  appendQuoteToDraftKey(draftKey, buildVideoPageQuote(video), null);
  touchVideoDiscussion(discussion.id, video.currentTime);
  return draftKey;
}
