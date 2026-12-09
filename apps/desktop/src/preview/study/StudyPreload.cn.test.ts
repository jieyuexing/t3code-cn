// @effect-diagnostics nodeBuiltinImport:off - Reads the golden haken samples beside this test.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  STUDY_CONFIG_CHANNEL,
  STUDY_REQUEST_HOST_CHANNEL,
  STUDY_RESPONSE_CHANNEL,
  STUDY_SPEAK_CHANNEL,
  type StudyOutcome,
  type StudyRequest,
} from "./StudyProtocol.cn.ts";
import { openLookup } from "./StudyPreload.cn.ts";

const ipc = vi.hoisted(() => ({
  listeners: new Map<string, (event: unknown, payload: unknown) => void>(),
  toHost: [] as Array<{ readonly channel: string; readonly request: StudyRequest }>,
  toMain: [] as Array<{ readonly channel: string; readonly payload: unknown }>,
}));

vi.mock("electron", () => ({
  ipcRenderer: {
    on: (channel: string, listener: (event: unknown, payload: unknown) => void) => {
      ipc.listeners.set(channel, listener);
    },
    sendToHost: (channel: string, request: StudyRequest) => ipc.toHost.push({ channel, request }),
    send: (channel: string, payload: unknown) => ipc.toMain.push({ channel, payload }),
  },
}));

HTMLElement.prototype.showPopover ??= () => {};
if (!("adoptedStyleSheets" in ShadowRoot.prototype)) {
  Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", { value: [], writable: true });
}

const golden = (name: string): StudyOutcome => {
  const json = JSON.parse(
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "fixtures", `${name}.json`), "utf8"),
  ) as Record<string, unknown>;
  return typeof json.error_code === "string"
    ? { status: "error", code: json.error_code, message: String(json.error) }
    : { status: "ok", data: json };
};

const answerLast = async (outcome: StudyOutcome) => {
  const last = ipc.toHost.at(-1);
  if (last === undefined) throw new Error("no request sent");
  ipc.listeners.get(STUDY_RESPONSE_CHANNEL)?.({}, { id: last.request.id, outcome });
  // The card redraws two promise hops after the answer: the request, then the lookup.
  for (let hop = 0; hop < 3; hop += 1) await Promise.resolve();
};

const open = async (text: string, outcome: StudyOutcome) => {
  using attachShadow = vi.spyOn(Element.prototype, "attachShadow");
  const opened = openLookup(text, undefined, new DOMRect(10, 10, 80, 16));
  await answerLast(outcome);
  await opened;
  const root = attachShadow.mock.results[0]?.value as ShadowRoot | undefined;
  return root ?? null;
};

afterEach(() => {
  document.documentElement
    .querySelectorAll("[data-t3code-cn-study]")
    .forEach((node) => node.remove());
  ipc.toHost.length = 0;
});

it("asks the host with text and context only, then draws the word card", async () => {
  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: true });
  const root = await open("serendipity", golden("lookup-serendipity"));
  expect(ipc.toHost[0]).toEqual({
    channel: STUDY_REQUEST_HOST_CHANNEL,
    request: { id: expect.any(Number), op: "lookup", text: "serendipity", context: undefined },
  });
  const text = root?.textContent ?? "";
  expect(text).toContain("英 /ˌsɛr(ə)nˈdɪpɪti/");
  expect(text).toContain("美 /ˌsɛrənˈdɪpədi/");
  expect(text).toContain("机缘凑巧");
  expect(text).toContain("机缘巧合");
  expect(text).toContain("加入生词本");
  expect(text).toContain("讲解");
});

it("marks missing phonetics and keeps the pronounce buttons", async () => {
  const text = (await open("qwzxv", golden("lookup-unknown-word")))?.textContent ?? "";
  expect(text).toContain("暂无音标");
  expect(text).toContain("英");
});

it("lets each word of a sentence open its own card and go back", async () => {
  const root = await open(
    "The meeting was postponed because of the storm.",
    golden("lookup-sentence"),
  );
  expect(root?.textContent).not.toContain("暂无音标");
  expect(root?.textContent).not.toContain("加入生词本");
  const word = [...(root?.querySelectorAll("button.word") ?? [])].find(
    (node) => node.textContent === "postponed",
  ) as HTMLButtonElement | undefined;
  word?.click();
  expect(ipc.toHost.at(-1)?.request).toMatchObject({
    op: "lookup",
    text: "postponed",
    context: "The meeting was postponed because of the storm.",
  });
  await answerLast(golden("lookup-unknown-word"));
  expect(root?.textContent).toContain("‹ 返回句子");
});

it("folds the dictionary excerpt when a word has no senses", async () => {
  const root = await open("greediness", golden("lookup-excerpt-only"));
  expect(root?.querySelector("details summary")?.textContent).toBe("词典原文");
  expect(root?.querySelector("details")?.textContent).toContain("noun = greed 1");
});

it("retries a timed-out translation with the same lookup", async () => {
  const root = await open("serendipity", golden("lookup-translation-timeout"));
  expect(root?.textContent).toContain("机缘凑巧");
  const retry = [...(root?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "翻译超时",
  );
  retry?.click();
  expect(ipc.toHost.at(-1)?.request).toMatchObject({ op: "lookup", text: "serendipity" });
  await answerLast(golden("lookup-serendipity"));
  expect(root?.textContent).toContain("机缘巧合");
});

it("keeps 加入生词本 open whatever the lookup history did", async () => {
  for (const name of ["lookup-history-write-failed", "lookup-unknown-word-not-recorded"]) {
    const text = (await open("serendipity", golden(name)))?.textContent ?? "";
    expect(text, name).toContain("加入生词本");
    expect(text, name).not.toContain("已加入");
  }
  const failed = (await open("serendipity", golden("lookup-history-write-failed")))?.textContent;
  expect(failed).toContain("查词历史未写入");
  const plain = (await open("qwzxv", golden("lookup-unknown-word-not-recorded")))?.textContent;
  expect(plain).not.toContain("查词历史未写入");
});

it("stops reading aloud when the card closes", async () => {
  const root = await open("serendipity", golden("lookup-serendipity"));
  const close = root?.querySelector<HTMLButtonElement>("button.icon");
  close?.click();
  expect(document.querySelector("[data-t3code-cn-study]")).toBeNull();
  expect(ipc.toMain.at(-1)).toEqual({ channel: STUDY_SPEAK_CHANNEL, payload: { stop: true } });
});

it("draws no card when haken is missing, outdated, or the server skips the page", async () => {
  expect(
    await open("serendipity", { status: "error", code: "haken_outdated", message: "" }),
  ).toBeNull();
  expect(
    await open("serendipity", { status: "error", code: "haken_missing", message: "" }),
  ).toBeNull();
  expect(await open("serendipity", { status: "skipped", reason: "company" })).toBeNull();
});
