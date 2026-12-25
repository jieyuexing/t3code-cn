import { describe, expect, it } from "vite-plus/test";

import {
  INITIAL_SPLIT_CHAT,
  loadSplitChat,
  pickSplitChat,
  seeSplitChat,
  showSplitChat,
} from "./splitChat.cn";

const chat = (threadId: string) => ({ environmentId: "e", threadId });
const [a, b, d] = [chat("a"), chat("b"), chat("d")];

describe("分屏会话窗格的跟随", () => {
  it("进入时当场换到最新会话；抽屉里手选的保持到别处另开会话", () => {
    let state = showSplitChat(INITIAL_SPLIT_CHAT, true, a);
    expect(state.thread).toEqual(a);
    state = pickSplitChat(state, d, a);
    state = showSplitChat(showSplitChat(state, false, a), true, a);
    expect(state.thread).toEqual(d);
    state = showSplitChat(showSplitChat(state, false, b), true, b);
    expect(state).toMatchObject({ thread: b, waiting: false });
  });

  it("读盘没完成时先等；离开后到达的结果作废", () => {
    const waiting = showSplitChat(INITIAL_SPLIT_CHAT, true, undefined);
    expect(waiting.waiting).toBe(true);
    expect(loadSplitChat(waiting, a).thread).toEqual(a);
    const left = showSplitChat(waiting, false, undefined);
    expect(loadSplitChat(left, a)).toBe(left);
  });

  it("读盘前手选立即生效，迟到的记忆不换掉它", () => {
    let state = pickSplitChat(showSplitChat(INITIAL_SPLIT_CHAT, true, undefined), d, undefined);
    expect(state).toMatchObject({ thread: d, waiting: false });
    expect(loadSplitChat(state, a)).toBe(state);
    state = seeSplitChat(state, a);
    state = showSplitChat(showSplitChat(state, false, a), true, a);
    expect(state.thread).toEqual(d);
  });
});
