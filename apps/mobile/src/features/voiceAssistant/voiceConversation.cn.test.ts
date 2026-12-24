import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  conversationStep,
  createConversationStore,
  finalReplyOf,
  hearLevel,
  NO_SPEECH_MS,
  QUIET_AFTER_SPEECH_MS,
  readingOutcome,
  watchSilence,
  type Conversation,
  type ConversationEvent,
} from "./voiceConversation.cn";

const KEY = "env:thread";
const REPLY = { messageId: "m1", text: "改好了。测试都过了。" };

function run(events: ReadonlyArray<ConversationEvent>, start: Conversation | null = null) {
  return events.reduce<Conversation | null>(conversationStep, start);
}

const started = run([{ type: "toggle", key: KEY }]);

describe("the conversation loop", () => {
  it("starts by listening", () => {
    expect(started).toMatchObject({ key: KEY, phase: "listening", misses: 0, reply: null });
  });

  it("sends what was heard, once transcribed", () => {
    expect(run([{ type: "finishing" }, { type: "transcribed" }], started)?.phase).toBe("sending");
    // Stopped early from the composer's own stop button: the transcript still goes out.
    expect(run([{ type: "transcribed" }], started)?.phase).toBe("sending");
  });

  it("waits for the turn, reads its answer, then listens again", () => {
    const speaking = run(
      [{ type: "transcribed" }, { type: "sent" }, { type: "turn-done", reply: REPLY }],
      started,
    );
    expect(speaking).toMatchObject({ phase: "speaking", reply: REPLY });
    const listening = run([{ type: "spoken" }], speaking);
    expect(listening).toMatchObject({ phase: "listening", reply: null });
    expect(listening!.step).toBeGreaterThan(speaking!.step);
  });

  it("listens straight away when the turn left nothing to read", () => {
    const next = run(
      [{ type: "transcribed" }, { type: "sent" }, { type: "turn-done", reply: null }],
      started,
    );
    expect(next?.phase).toBe("listening");
  });

  it("ends after two listens in a row that heard nothing", () => {
    const once = run([{ type: "finishing" }, { type: "no-speech" }], started);
    expect(once).toMatchObject({ phase: "listening", misses: 1 });
    expect(run([{ type: "no-speech" }], once)).toBeNull();
  });

  it("forgets earlier empty listens once something was said", () => {
    const next = run(
      [
        { type: "no-speech" },
        { type: "transcribed" },
        { type: "sent" },
        { type: "turn-done", reply: null },
        { type: "no-speech" },
      ],
      started,
    );
    expect(next).toMatchObject({ phase: "listening", misses: 1 });
  });

  it("stops when its chat leaves the screen, at any phase", () => {
    for (const events of [
      [],
      [{ type: "transcribed" }],
      [{ type: "transcribed" }, { type: "sent" }],
      [{ type: "transcribed" }, { type: "sent" }, { type: "turn-done", reply: REPLY }],
    ] satisfies ReadonlyArray<ReadonlyArray<ConversationEvent>>) {
      expect(run([...events, { type: "leave", key: KEY }], started)).toBeNull();
    }
    expect(run([{ type: "leave", key: "env:other" }], started)).toBe(started);
  });

  it("a tap while reading interrupts and listens; any other tap ends it", () => {
    const speaking = run(
      [{ type: "transcribed" }, { type: "sent" }, { type: "turn-done", reply: REPLY }],
      started,
    );
    expect(run([{ type: "toggle", key: KEY }], speaking)?.phase).toBe("listening");
    expect(run([{ type: "toggle", key: KEY }], started)).toBeNull();
  });

  it("moves to another chat when started there, and ends on a failure", () => {
    expect(run([{ type: "toggle", key: "env:other" }], started)).toMatchObject({
      key: "env:other",
      phase: "listening",
    });
    expect(run([{ type: "failed" }], started)).toBeNull();
  });

  it("ignores events that arrive after their phase passed", () => {
    expect(run([{ type: "sent" }, { type: "spoken" }], started)).toBe(started);
    expect(run([{ type: "turn-done", reply: REPLY }], started)).toBe(started);
  });

  it("notifies only on change", () => {
    const store = createConversationStore();
    let notified = 0;
    store.subscribe(() => (notified += 1));
    store.dispatch({ type: "spoken" });
    store.dispatch({ type: "toggle", key: KEY });
    store.dispatch({ type: "sent" });
    expect(notified).toBe(1);
  });
});

describe("silence ends a listen", () => {
  const LOUD = 0.5;
  const QUIET = 0.03;

  function feed(levels: ReadonlyArray<readonly [number, number]>) {
    let watch = watchSilence(0);
    let done = false;
    for (const [at, level] of levels) {
      const heard = hearLevel(watch, level, at);
      watch = heard.watch;
      done = heard.done;
    }
    return done;
  }

  it("waits for a pause after speech", () => {
    expect(
      feed([
        [100, LOUD],
        [1_000, QUIET],
        [100 + QUIET_AFTER_SPEECH_MS - 1, QUIET],
      ]),
    ).toBe(false);
    expect(
      feed([
        [100, LOUD],
        [1_000, QUIET],
        [100 + QUIET_AFTER_SPEECH_MS, QUIET],
      ]),
    ).toBe(true);
  });

  it("restarts the pause on every word", () => {
    expect(
      feed([
        [100, LOUD],
        [1_900, LOUD],
        [2_500, QUIET],
      ]),
    ).toBe(false);
  });

  it("does not take room noise for speech, and gives up on a silent room", () => {
    expect(
      feed([
        [1_000, QUIET],
        [NO_SPEECH_MS - 1, QUIET],
      ]),
    ).toBe(false);
    expect(
      feed([
        [1_000, QUIET],
        [NO_SPEECH_MS, QUIET],
      ]),
    ).toBe(true);
  });
});

describe("the answer read aloud", () => {
  let position = 0;
  const row = (
    item: Record<string, unknown>,
    visibility: OrchestrationV2ProjectedTurnItem["visibility"] = "local",
  ) => ({ position: position++, visibility, item }) as unknown as OrchestrationV2ProjectedTurnItem;
  const user = (text: string) => row({ type: "user_message", text });
  const answer = (text: string, extra: Record<string, unknown> = {}) =>
    row({ type: "assistant_message", messageId: `id-${text}`, text, streaming: false, ...extra });

  it("is the last finished answer after the latest user message", () => {
    expect(
      finalReplyOf([
        user("上一个问题"),
        answer("上一轮的回答"),
        user("这一轮的问题"),
        answer("先查一下。", { phase: "commentary" }),
        row({ type: "tool_call" }),
        answer("查好了。"),
      ]),
    ).toEqual({ messageId: "id-查好了。", text: "查好了。" });
  });

  it("is nothing while the answer streams or before one arrives", () => {
    expect(finalReplyOf([user("问题"), answer("写到一半", { streaming: true })])).toBeNull();
    expect(
      finalReplyOf([
        user("问题"),
        answer("中途的话。"),
        answer("最终回答写到一半", { streaming: true }),
      ]),
    ).toBeNull();
    expect(finalReplyOf([user("上一个"), answer("旧回答"), user("新问题")])).toBeNull();
    // Codex's progress notes are not the answer, even when one comes last.
    expect(finalReplyOf([user("问题"), answer("先查一下。", { phase: "commentary" })])).toBeNull();
  });

  it("skips answers a fork inherited", () => {
    const inherited = row(
      { type: "assistant_message", messageId: "x", text: "继承的", streaming: false },
      "inherited",
    );
    expect(finalReplyOf([user("问题"), inherited])).toBeNull();
  });
});

describe("when reading the answer is over", () => {
  const ID = "env:thread:m1";
  const idle: ReadAloudState = { id: null, status: "idle" };
  const outcome = (
    state: ReadAloudState,
    settled: boolean,
    reading = state.id === ID && state.status !== "idle" && state.status !== "error",
  ) => readingOutcome({ settled, state, id: ID, reading });

  it("keeps reading while the start has not returned, even through idle", () => {
    // A start publishes idle before loading, and a jump, seek or speed change starts again.
    expect(outcome(idle, false)).toBe("reading");
    expect(outcome({ id: ID, status: "loading" }, false)).toBe("reading");
    expect(outcome({ id: ID, status: "playing" }, false)).toBe("reading");
  });

  it("keeps reading when the reply was started again after its first start returned", () => {
    expect(outcome({ id: ID, status: "playing" }, true)).toBe("reading");
    expect(outcome({ id: ID, status: "paused" }, true)).toBe("reading");
  });

  it("is done once the start returned and the reply is no longer read", () => {
    expect(outcome(idle, true)).toBe("done");
    // Nothing to read (only code, read aloud turned off) never leaves idle.
    expect(outcome(idle, true, false)).toBe("done");
    // Another reply's button took over.
    expect(outcome({ id: "env:thread:m2", status: "playing" }, true)).toBe("done");
  });

  it("fails only on this reply's error", () => {
    expect(outcome({ id: ID, status: "error", error: "no voice" }, false)).toBe("failed");
    expect(outcome({ id: ID, status: "error", error: "no voice" }, true)).toBe("failed");
    expect(outcome({ id: "env:thread:m2", status: "error", error: "x" }, true)).toBe("done");
  });
});
