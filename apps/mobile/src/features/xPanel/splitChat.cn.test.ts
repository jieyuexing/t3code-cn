import { describe, expect, it } from "vite-plus/test";

import { INITIAL_SPLIT_CHAT, loadSplitChat, pickSplitChat, showSplitChat } from "./splitChat.cn";

/** 本次运行里打开过的。 */
const chat = (threadId: string) => ({ environmentId: "e", threadId, opened: true });
/** 读盘恢复的旧记录。 */
const restored = (threadId: string) => ({ ...chat(threadId), opened: false });
const thread = (threadId: string) => ({ environmentId: "e", threadId });
const [a, b, d] = [chat("a"), chat("b"), thread("d")];

describe("分屏会话窗格的跟随", () => {
  it("进入时当场换到最新会话；抽屉里手选的保持到别处另开会话", () => {
    let state = showSplitChat(INITIAL_SPLIT_CHAT, true, a);
    expect(state.thread).toEqual(thread("a"));
    state = pickSplitChat(state, d, a);
    state = showSplitChat(showSplitChat(state, false, a), true, a);
    expect(state.thread).toEqual(d);
    state = showSplitChat(showSplitChat(state, false, b), true, b);
    expect(state).toMatchObject({ thread: thread("b"), waiting: false });
  });

  it("读盘没完成时先等；离开后到达的结果作废", () => {
    const waiting = showSplitChat(INITIAL_SPLIT_CHAT, true, undefined);
    expect(waiting.waiting).toBe(true);
    expect(loadSplitChat(waiting, restored("a")).thread).toEqual(thread("a"));
    const left = showSplitChat(waiting, false, undefined);
    expect(loadSplitChat(left, restored("a"))).toBe(left);
  });

  it("读盘前手选的，跨标签保持，读出的旧记录换不掉", () => {
    let state = pickSplitChat(showSplitChat(INITIAL_SPLIT_CHAT, true, undefined), d, undefined);
    expect(state).toMatchObject({ thread: d, waiting: false });
    const again = (last: Parameters<typeof showSplitChat>[2]) =>
      showSplitChat(showSplitChat(state, false, last), true, last);
    // 读盘一直没返回。
    expect(again(undefined)).toMatchObject({ thread: d, waiting: false });
    // 返回了旧记录；之后主动打开同一个会话才跟过去。
    state = again(restored("a"));
    expect(state.thread).toEqual(d);
    expect(again(a).thread).toEqual(thread("a"));
    // 读盘返回前在别处新开的。
    expect(again(chat("c")).thread).toEqual(thread("c"));
  });
});
