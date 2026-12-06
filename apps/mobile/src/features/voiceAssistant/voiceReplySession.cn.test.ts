import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { Speaker } from "./speaker.cn";
import {
  createVoiceReplySession,
  threadRowsOf,
  type ThreadSwitchStore,
} from "./voiceReplySession.cn";

function fakeSpeaker() {
  const log: string[] = [];
  const speaker: Speaker = {
    speak: (text) => log.push(text),
    stop: () => log.push("<stop>"),
    isSpeaking: () => false,
    subscribe: () => () => {},
  };
  return { speaker, log };
}

function memoryStore(initial: ReadonlyArray<string> = []) {
  const saved = new Set(initial);
  const store: ThreadSwitchStore = {
    enabledThreads: () => [...saved],
    setThreadEnabled: (key, enabled) => void (enabled ? saved.add(key) : saved.delete(key)),
  };
  return { store, saved };
}

const row = (
  position: number,
  item: {
    id: string;
    type: "assistant_message" | "user_message";
    text: string;
    streaming?: boolean;
  },
  visibility: "local" | "inherited" = "local",
) =>
  ({
    position,
    visibility,
    item: { ...item, streaming: item.streaming ?? true },
  }) as unknown as OrchestrationV2ProjectedTurnItem;

describe("threadRowsOf", () => {
  it("keeps every row in order and text only for the thread's own replies", () => {
    const rows = threadRowsOf([
      row(0, { id: "i", type: "assistant_message", text: "源会话的。" }, "inherited"),
      row(1, { id: "u", type: "user_message", text: "问" }),
      row(2, { id: "a", type: "assistant_message", text: "我的。", streaming: false }),
    ]);
    expect(rows).toEqual([
      { id: "i", reply: null },
      { id: "u", reply: null },
      { id: "a", reply: { text: "我的。", streaming: false } },
    ]);
  });
});

describe("one thread speaks at a time", () => {
  it("silences the previous thread when another takes the speaker", () => {
    const { speaker, log } = fakeSpeaker();
    const session = createVoiceReplySession(speaker, memoryStore().store);
    session.claim("env:a");
    session.update("env:a", [row(0, { id: "u", type: "user_message", text: "?" })]);
    session.update("env:a", [row(1, { id: "r", type: "assistant_message", text: "甲一。" })]);
    session.claim("env:b");
    session.update("env:a", [row(1, { id: "r", type: "assistant_message", text: "甲一。甲二。" })]);
    expect(log).toEqual(["甲一。", "<stop>"]);
  });

  it("stops when the thread leaves the screen and ignores a stale release", () => {
    const { speaker, log } = fakeSpeaker();
    const session = createVoiceReplySession(speaker, memoryStore().store);
    session.claim("env:a");
    session.claim("env:b");
    log.length = 0;
    session.release("env:a");
    expect(log).toEqual([]);
    session.release("env:b");
    expect(log).toEqual(["<stop>"]);
  });
});

describe("a thread with two headers mounted", () => {
  it("keeps reading until its last header lets go", () => {
    const { speaker, log } = fakeSpeaker();
    const session = createVoiceReplySession(speaker, memoryStore().store);
    session.claim("env:a");
    session.claim("env:a");
    session.update("env:a", [row(0, { id: "u", type: "user_message", text: "?" })]);
    session.release("env:a");
    session.update("env:a", [
      row(0, { id: "u", type: "user_message", text: "?" }),
      row(1, { id: "r", type: "assistant_message", text: "还在读。" }),
    ]);
    session.release("env:a");
    expect(log).toEqual(["还在读。", "<stop>"]);
  });

  it("passes the speaker to a thread still on screen when the owner leaves", () => {
    const { speaker, log } = fakeSpeaker();
    const session = createVoiceReplySession(speaker, memoryStore().store);
    session.claim("env:a");
    session.claim("env:b");
    session.release("env:b");
    session.update("env:a", [row(0, { id: "u", type: "user_message", text: "?" })]);
    session.update("env:a", [
      row(0, { id: "u", type: "user_message", text: "?" }),
      row(1, { id: "r", type: "assistant_message", text: "甲。" }),
    ]);
    expect(log).toEqual(["<stop>", "<stop>", "甲。"]);
  });
});

describe("stop", () => {
  it("interrupts and keeps the rest of the reply silent", () => {
    const { speaker, log } = fakeSpeaker();
    const session = createVoiceReplySession(speaker, memoryStore().store);
    session.claim("env:a");
    session.update("env:a", []);
    session.update("env:a", [row(0, { id: "u", type: "user_message", text: "?" })]);
    session.update("env:a", [row(1, { id: "r", type: "assistant_message", text: "一。" })]);
    session.stop();
    session.update("env:a", [row(1, { id: "r", type: "assistant_message", text: "一。二。" })]);
    expect(log).toEqual(["一。", "<stop>"]);
  });
});

describe("per-thread switch", () => {
  it("reads the saved switches and writes changes through", () => {
    const { store, saved } = memoryStore(["env:a"]);
    const session = createVoiceReplySession(fakeSpeaker().speaker, store);
    let notified = 0;
    session.subscribeEnabled(() => (notified += 1));
    expect(session.isEnabled("env:a")).toBe(true);
    session.setEnabled("env:b", true);
    session.setEnabled("env:a", false);
    expect([...saved]).toEqual(["env:b"]);
    expect(session.isEnabled("env:a")).toBe(false);
    expect(notified).toBe(2);
  });
});
