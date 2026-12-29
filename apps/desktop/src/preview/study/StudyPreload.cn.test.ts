// oxlint-disable effecttsgo/node-builtin-import -- Reads the golden haken samples beside this test.
// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { setLocale } from "gt-i18n";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  STUDY_COMPOSE_CHANNEL,
  STUDY_CONFIG_CHANNEL,
  STUDY_COPY_CHANNEL,
  STUDY_REQUEST_HOST_CHANNEL,
  STUDY_RESPONSE_CHANNEL,
  STUDY_SPEAK_CHANNEL,
  type StudyOutcome,
  type StudyRequest,
} from "./StudyProtocol.cn.ts";
import { openLookup } from "./StudyPreload.cn.ts";
import { attachStudyMessages } from "./StudySpeech.cn.ts";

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

function studyGuest() {
  let domReady: (() => void) | undefined;
  const contents = {
    on(event: string, listener: () => void) {
      expect(event).toBe("dom-ready");
      domReady = listener;
    },
    send(channel: string, payload: unknown) {
      ipc.listeners.get(channel)?.({}, payload);
    },
  };
  attachStudyMessages(contents as unknown as Electron.WebContents);
  return { finishPageLoad: () => domReady?.() };
}

beforeEach(async () => {
  await setLocale("en");
  studyGuest().finishPageLoad();
});

afterEach(async () => {
  await setLocale("en");
  document.documentElement
    .querySelectorAll("[data-t3code-cn-study]")
    .forEach((node) => node.remove());
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
  ipc.toHost.length = 0;
  ipc.toMain.length = 0;
});

/** The AI menu's trigger; ⌥E runs the same path but only for trusted key events. */
const compose = () => {
  using attachShadow = vi.spyOn(Element.prototype, "attachShadow");
  ipc.listeners.get(STUDY_COMPOSE_CHANNEL)?.({}, undefined);
  return attachShadow.mock.results[0]?.value as ShadowRoot | undefined;
};

const replyBox = (value: string) => {
  const field = document.createElement("textarea");
  field.value = value;
  document.body.append(field);
  field.focus();
  return field;
};

const buttonNamed = (root: ShadowRoot | undefined, label: string) =>
  [...(root?.querySelectorAll("button") ?? [])].filter((node) => node.textContent === label);

// Model output differs on every run, so expected text is read from the same golden sample.
const composed = (name: "compose-to-en" | "compose-polish") => {
  const outcome = golden(name);
  if (outcome.status !== "ok") throw new Error(`${name} is not an answer`);
  const data = outcome.data as {
    options: Array<{ text: string }>;
    changes: Array<{ from: string; to: string }>;
    expressions: Array<{ en: string; zh: string }>;
  };
  return { outcome, ...data };
};

it("rewrites the focused reply box only when asked, and never types into it by itself", async () => {
  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: true });
  const field = replyBox("谢谢分享，回头试试再来反馈。");
  const toEn = composed("compose-to-en");
  const root = compose();
  expect(ipc.toHost.at(-1)?.request).toEqual({
    id: expect.any(Number),
    op: "compose",
    text: "谢谢分享，回头试试再来反馈。",
  });
  expect(root?.textContent).toContain("Generating…");
  await answerLast(toEn.outcome);
  expect(root?.querySelector(".title")?.textContent).toBe("To English");
  for (const option of toEn.options) expect(root?.textContent).toContain(option.text);
  expect(field.value).toBe("谢谢分享，回头试试再来反馈。");

  const copies = buttonNamed(root, "Copy");
  expect(copies).toHaveLength(toEn.options.length);
  expect(copies.map((node) => node.className)).toEqual(
    toEn.options.map((_option, index) => (index === 0 ? "primary" : "")),
  );
  copies.at(-1)?.click();
  expect(ipc.toMain.at(-1)).toEqual({
    channel: STUDY_COPY_CHANNEL,
    payload: { text: toEn.options.at(-1)?.text },
  });
  expect(copies.at(-1)?.textContent).toBe("Copied");

  window.dispatchEvent(new Event("scroll"));
  expect(document.querySelector("[data-t3code-cn-study]")).not.toBeNull();
});

it("fills by typing over the original text, and falls back to ⌘V when the page refuses", async () => {
  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: true });
  const field = replyBox("谢谢分享！");
  const toEn = composed("compose-to-en");
  const execCommand = vi.fn((_command: string, _ui?: boolean, _value?: string): boolean => {
    throw new Error("the page's editor threw");
  });
  Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
  const root = compose();
  await answerLast(toEn.outcome);

  buttonNamed(root, "Insert")[0]?.click();
  expect(execCommand).toHaveBeenLastCalledWith("insertText", false, toEn.options[0]?.text);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
  expect(root?.textContent).toContain("Couldn’t insert. Copied, press ⌘V.");
  expect(ipc.toMain.at(-1)).toEqual({
    channel: STUDY_COPY_CHANNEL,
    payload: { text: toEn.options[0]?.text },
  });
  expect(field.value).toBe("谢谢分享！");

  execCommand.mockReturnValue(false);
  buttonNamed(root, "Insert")[0]?.click();
  expect(root?.textContent?.match(/press ⌘V/gu)).toHaveLength(2);

  execCommand.mockReturnValue(true);
  buttonNamed(root, "Insert")[0]?.click();
  expect(document.querySelector("[data-t3code-cn-study]")).toBeNull();
});

it("rewrites only the selected part of a field, and saves an expression with its note", async () => {
  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: true });
  const field = replyBox("Hi all. I am very agree with your opinion.");
  field.setSelectionRange(8, field.value.length);
  const polish = composed("compose-polish");
  const root = compose();
  expect(ipc.toHost.at(-1)?.request.text).toBe("I am very agree with your opinion.");
  await answerLast(polish.outcome);
  expect(root?.querySelector(".title")?.textContent).toBe("Polish");
  expect([...(root?.querySelectorAll("del") ?? [])].map((node) => node.textContent)).toEqual(
    polish.changes.map((change) => change.from),
  );
  expect([...(root?.querySelectorAll("ins") ?? [])].map((node) => node.textContent)).toEqual(
    polish.changes.map((change) => change.to),
  );

  const saves = buttonNamed(root, "Save expression");
  expect(saves).toHaveLength(polish.expressions.length);
  saves[0]?.click();
  expect(ipc.toHost.at(-1)?.request).toMatchObject({
    op: "vocab",
    text: polish.expressions[0]?.en,
    translation: polish.expressions[0]?.zh,
    note: expect.stringMatching(/^\[expr\] \S/u),
  });
  await answerLast({ status: "ok", data: { added: true } });
  expect(buttonNamed(root, "Saved")).toHaveLength(1);
});

const post = (text: string, quoted = "") =>
  `<article data-testid="tweet"><div data-testid="tweetText">${text}</div>${
    quoted && `<div role="link"><div data-testid="tweetText">${quoted}</div></div>`
  }</article>`;

it.each([
  {
    name: "the post right above the reply box, without the post it quotes",
    page: `${post("Earlier in the thread")}${post("Anyone else seeing 502s?", "Quoted")}<textarea></textarea>${post("Another reply")}`,
    context: "Anyone else seeing 502s?",
  },
  {
    name: "the post in the reply dialog, not the timeline behind it",
    page: `${post("Timeline")}<div role="dialog">${post("Shipped v2.0")}<textarea></textarea></div>`,
    context: "Shipped v2.0",
  },
  {
    name: "the post quoted below the box in a dialog",
    page: `${post("Timeline")}<div role="dialog"><textarea></textarea><div data-testid="tweetText">Hot take</div></div>`,
    context: "Hot take",
  },
  {
    name: "nothing for a new post in a dialog",
    page: `${post("Timeline")}<div role="dialog"><textarea></textarea></div>`,
    context: undefined,
  },
  {
    name: "nothing for a new post above the timeline",
    page: `<textarea></textarea>${post("Timeline")}`,
    context: undefined,
  },
])("sends as context $name", async ({ page, context }) => {
  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: true });
  document.body.innerHTML = page;
  const field = document.querySelector("textarea");
  if (field === null) throw new Error("no reply box");
  field.value = "同感，我这边也是";
  field.focus();
  const root = compose();
  expect(ipc.toHost.at(-1)?.request).toEqual({
    id: expect.any(Number),
    op: "compose",
    text: "同感，我这边也是",
    context,
  });
  await answerLast(composed("compose-to-en").outcome);
  expect(root?.textContent?.includes("Used the post you’re replying to")).toBe(
    context !== undefined,
  );
});

it("asks for text before calling haken, and stays off where study is off", () => {
  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: true });
  const root = compose();
  expect(root?.textContent).toContain("Select text or click the field you want to write in");
  expect(ipc.toHost).toHaveLength(0);

  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: false });
  replyBox("谢谢分享！");
  expect(compose()).toBeUndefined();
  expect(ipc.toHost).toHaveLength(0);
});

it("asks the host with text and context only, then draws the word card", async () => {
  ipc.listeners.get(STUDY_CONFIG_CHANNEL)?.({}, { enabled: true });
  const root = await open("serendipity", golden("lookup-serendipity"));
  expect(ipc.toHost[0]).toEqual({
    channel: STUDY_REQUEST_HOST_CHANNEL,
    request: { id: expect.any(Number), op: "lookup", text: "serendipity", context: undefined },
  });
  const text = root?.textContent ?? "";
  expect(text).toContain("UK /ˌsɛr(ə)nˈdɪpɪti/");
  expect(text).toContain("US /ˌsɛrənˈdɪpədi/");
  expect(text).toContain("机缘凑巧");
  expect(text).toContain("机缘巧合");
  expect(text).toContain("Add to vocabulary");
  expect(text).toContain("Explain");
});

it("uses the current desktop language on a new page load", async () => {
  const guest = studyGuest();
  guest.finishPageLoad();
  const en = await open("serendipity", golden("lookup-serendipity"));
  expect(en?.textContent).toContain("Add to vocabulary");
  expect(en?.querySelector("button[title='UK pronunciation']")).not.toBeNull();
  expect(en?.querySelector("button.icon")?.getAttribute("title")).toBe("Close (Esc)");

  await setLocale("zh");
  guest.finishPageLoad();
  const zh = await open("serendipity", golden("lookup-serendipity"));
  expect(zh?.textContent).toContain("加入生词本");
  expect(zh?.textContent).toContain("讲解");
  expect(zh?.querySelector("button[title='英式发音']")).not.toBeNull();
  expect(zh?.querySelector("button.icon")?.getAttribute("title")).toBe("关闭（Esc）");
});

it("marks missing phonetics and keeps the pronounce buttons", async () => {
  const text = (await open("qwzxv", golden("lookup-unknown-word")))?.textContent ?? "";
  expect(text).toContain("No pronunciation guide");
  expect(text).toContain("UK");
});

it("lets each word of a sentence open its own card and go back", async () => {
  const root = await open(
    "The meeting was postponed because of the storm.",
    golden("lookup-sentence"),
  );
  expect(root?.textContent).not.toContain("No pronunciation guide");
  expect(root?.textContent).not.toContain("Add to vocabulary");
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
  expect(root?.textContent).toContain("‹ Back to sentence");
});

it("folds the dictionary excerpt when a word has no senses", async () => {
  const root = await open("greediness", golden("lookup-excerpt-only"));
  expect(root?.querySelector("details summary")?.textContent).toBe("Dictionary excerpt");
  expect(root?.querySelector("details")?.textContent).toContain("noun = greed 1");
});

it("retries a timed-out translation with the same lookup", async () => {
  const root = await open("serendipity", golden("lookup-translation-timeout"));
  expect(root?.textContent).toContain("机缘凑巧");
  const retry = [...(root?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Translation timed out",
  );
  retry?.click();
  expect(ipc.toHost.at(-1)?.request).toMatchObject({ op: "lookup", text: "serendipity" });
  await answerLast(golden("lookup-serendipity"));
  expect(root?.textContent).toContain("机缘巧合");
});

it("keeps Add to vocabulary open whatever the lookup history did", async () => {
  for (const name of ["lookup-history-write-failed", "lookup-unknown-word-not-recorded"]) {
    const text = (await open("serendipity", golden(name)))?.textContent ?? "";
    expect(text, name).toContain("Add to vocabulary");
    expect(text, name).not.toContain("Added");
  }
  const failed = (await open("serendipity", golden("lookup-history-write-failed")))?.textContent;
  expect(failed).toContain("Lookup history wasn’t saved");
  const plain = (await open("qwzxv", golden("lookup-unknown-word-not-recorded")))?.textContent;
  expect(plain).not.toContain("Lookup history wasn’t saved");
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
