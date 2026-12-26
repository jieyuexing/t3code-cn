import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { scopedThreadKey } from "../../lib/scopedEntities";

export interface ChatThread {
  readonly environmentId: string;
  readonly threadId: string;
}

export interface RecentThread extends ChatThread {
  /** 本次运行里有人打开的；读盘恢复的和应用自动重开的旧记录不算。 */
  readonly opened: boolean;
}

export interface SplitChatState {
  readonly shown: boolean;
  /** 内存里还没有最近会话，在等读盘；读出前不挂会话页。 */
  readonly waiting: boolean;
  /** thread 是在抽屉里手选的。 */
  readonly picked: boolean;
  /** 手选时已经打开过的那个会话，之后另开别的才换掉手选。 */
  readonly seen: string | null;
  readonly thread: ChatThread | null;
}

export const INITIAL_SPLIT_CHAT: SplitChatState = {
  shown: false,
  waiting: false,
  picked: false,
  seen: null,
  thread: null,
};

export const chatThreadKey = (thread: ChatThread) =>
  scopedThreadKey(EnvironmentId.make(thread.environmentId), ThreadId.make(thread.threadId));

const openedKey = (last: RecentThread | undefined) => (last?.opened ? chatThreadKey(last) : null);

/** 跟到最近会话；手选一直有效，直到别处主动打开了另一个会话。 */
function follow(state: SplitChatState, last: RecentThread | undefined): SplitChatState {
  const opened = openedKey(last);
  if (state.picked && (opened === null || opened === state.seen)) {
    return { ...state, waiting: false };
  }
  return {
    ...state,
    waiting: false,
    picked: false,
    thread: last ? { environmentId: last.environmentId, threadId: last.threadId } : null,
  };
}

/**
 * 浏览器页进出。内存里的最近会话以它为准（读盘结果盖不过它），进入时当场定下来；
 * 内存里没有又没手选过时，分不清「没有」和「还没读完」，等一次读盘。
 */
export function showSplitChat(
  state: SplitChatState,
  shown: boolean,
  last: RecentThread | undefined,
): SplitChatState {
  if (!shown) return { ...state, shown, waiting: false };
  return last || state.picked
    ? { ...follow(state, last), shown }
    : { ...state, shown, waiting: true };
}

/** 读盘完成；已经离开本页或手选过就作废。 */
export function loadSplitChat(state: SplitChatState, last: RecentThread | undefined) {
  return state.waiting ? follow(state, last) : state;
}

export function pickSplitChat(
  state: SplitChatState,
  thread: ChatThread,
  last: RecentThread | undefined,
): SplitChatState {
  return { ...state, waiting: false, picked: true, seen: openedKey(last), thread };
}
