import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { scopedThreadKey } from "../../lib/scopedEntities";

export interface ChatThread {
  readonly environmentId: string;
  readonly threadId: string;
}

export interface SplitChatState {
  readonly shown: boolean;
  /** 内存里还没有最近会话，在等读盘；读出前不挂会话页。 */
  readonly waiting: boolean;
  /** 已经跟过或手选时看过的最近会话。 */
  readonly seen: string | null;
  readonly thread: ChatThread | null;
}

export const INITIAL_SPLIT_CHAT: SplitChatState = {
  shown: false,
  waiting: false,
  seen: null,
  thread: null,
};

export const chatThreadKey = (thread: ChatThread) =>
  scopedThreadKey(EnvironmentId.make(thread.environmentId), ThreadId.make(thread.threadId));

const keyOf = (last: ChatThread | undefined) => (last ? chatThreadKey(last) : null);

/** 最近会话和上次看过的不同，说明在别处打开过新会话，跟过去；否则保持现在这个。 */
function follow(state: SplitChatState, last: ChatThread | undefined): SplitChatState {
  const seen = keyOf(last);
  return {
    ...state,
    waiting: false,
    seen,
    thread:
      seen === state.seen
        ? state.thread
        : last
          ? { environmentId: last.environmentId, threadId: last.threadId }
          : null,
  };
}

/**
 * 浏览器页进出。内存里的最近会话以它为准（读盘结果盖不过它），进入时当场定下来；
 * 内存里没有时分不清「没有」和「还没读完」，等一次读盘。
 */
export function showSplitChat(
  state: SplitChatState,
  shown: boolean,
  last: ChatThread | undefined,
): SplitChatState {
  if (!shown) return { ...state, shown, waiting: false };
  return last ? { ...follow(state, last), shown } : { ...state, shown, waiting: true };
}

/** 读盘完成；已经离开本页或手选过就作废。 */
export function loadSplitChat(state: SplitChatState, last: ChatThread | undefined) {
  return state.waiting ? follow(state, last) : state;
}

export function seeSplitChat(state: SplitChatState, last: ChatThread | undefined): SplitChatState {
  return { ...state, seen: keyOf(last) };
}

export function pickSplitChat(
  state: SplitChatState,
  thread: ChatThread,
  last: ChatThread | undefined,
): SplitChatState {
  return { ...seeSplitChat(state, last), waiting: false, thread };
}
