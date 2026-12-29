// oxlint-disable effecttsgo/node-builtin-import -- Reads the golden haken samples beside this test.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { getStudyMessages } from "../../i18n/previewMessages.cn.ts";

import type { StudyOutcome } from "./StudyProtocol.cn.ts";
import {
  composeView as localizedComposeView,
  explainView as localizedExplainView,
  isMainlyEnglish,
  lookupView as localizedLookupView,
  markdownBlocks,
  sentenceAround,
  splitSentence,
} from "./studyLogic.cn.ts";

const copy = getStudyMessages();
const composeView = (outcome: StudyOutcome) => localizedComposeView(outcome, copy);
const explainView = (outcome: StudyOutcome) => localizedExplainView(outcome, copy);
const lookupView = (outcome: StudyOutcome) => localizedLookupView(outcome, copy);

// Golden stdout of the real haken binary (contract §6.1); the server wraps it like parseHakenOutput.
const golden = (name: string): StudyOutcome => {
  const json = JSON.parse(
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "fixtures", `${name}.json`), "utf8"),
  ) as Record<string, unknown>;
  return typeof json.error_code === "string"
    ? { status: "error", code: json.error_code, message: String(json.error) }
    : { status: "ok", data: json };
};

const card = (name: string) => {
  const view = lookupView(golden(name));
  if (view.type !== "card") throw new Error(`${name} is not a card`);
  return view.card;
};

describe("lookupView (contract §5)", () => {
  it("shows phonetics, senses and translation for a word and a phrase", () => {
    const word = card("lookup-serendipity");
    expect(word.phonetics).toEqual([
      { accent: "uk", ipa: "ˌsɛr(ə)nˈdɪpɪti" },
      { accent: "us", ipa: "ˌsɛrənˈdɪpədi" },
    ]);
    expect(word.senses[0]).toEqual({ pos: "noun", zh: "机缘凑巧", en: "luck" });
    expect(word.translation).toBe("机缘巧合");
    expect(word.vocabHint).toBeNull();
    expect(card("lookup-take-off")).toMatchObject({ kind: "phrase", translation: "起飞" });
  });

  it("hides phonetics and senses for a sentence", () => {
    expect(card("lookup-sentence")).toMatchObject({
      kind: "sentence",
      phonetics: null,
      senses: [],
      translation: "由于暴风雨，会议推迟了。",
    });
  });

  it("marks a word without phonetics or senses instead of hiding the card", () => {
    expect(card("lookup-unknown-word")).toMatchObject({
      phonetics: [],
      senses: [],
      excerpt: null,
      translation: "qwzxv",
    });
  });

  it("explains a missing translation when haken's lookup switch is off", () => {
    expect(card("lookup-serendipity-lookup-off").translation).toEqual({
      text: "Check global sharing and sharing for lookups.",
      retry: false,
    });
  });

  it("keeps the dictionary card when translation times out, fails or runs out of quota", () => {
    expect(card("lookup-translation-timeout")).toMatchObject({
      senses: [expect.anything(), expect.anything()],
      translation: { text: "Translation timed out", retry: true },
    });
    for (const name of ["lookup-translation-failed", "lookup-translation-quota"]) {
      expect(card(name).translation, name).toEqual({
        text: "Translation is temporarily unavailable",
        retry: false,
      });
    }
  });

  it("offers the dictionary excerpt when there are no senses", () => {
    expect(card("lookup-excerpt-only")).toMatchObject({
      senses: [],
      excerpt: expect.stringContaining("noun = greed 1"),
      translation: "贪欲",
    });
  });

  it("notes a failed history write without blocking the card, and ignores plain not-recorded", () => {
    expect(card("lookup-history-write-failed")).toMatchObject({
      translation: "机缘巧合",
      vocabHint: "Lookup history wasn’t saved",
    });
    expect(card("lookup-unknown-word-not-recorded").vocabHint).toBeNull();
  });

  it("reads words whose spelling is also pinyin, and English-only entries", () => {
    for (const name of ["lookup-run", "lookup-can"]) {
      expect(
        card(name).phonetics?.map((item) => item.accent),
        name,
      ).toEqual(["uk", "us"]);
    }
    expect(card("lookup-petrichor")).toMatchObject({
      phonetics: [{ accent: "uk" }],
      senses: [{ pos: "noun", zh: "", en: expect.stringMatching(/^a pleasant smell/u) }],
    });
  });

  it("maps haken failures and T3-side states to notices", () => {
    expect(lookupView(golden("lookup-unknown-word-no-translation"))).toEqual({
      type: "notice",
      notice: { text: "Word not found", retry: false },
    });
    expect(lookupView(golden("lookup-sentence-lookup-off"))).toMatchObject({
      type: "notice",
      notice: { text: "Check global sharing and sharing for lookups.", retry: false },
    });
    expect(lookupView({ status: "error", code: "haken_missing", message: "" })).toEqual({
      type: "hidden",
    });
    for (const code of ["haken_timeout", "haken_bad_output"]) {
      expect(lookupView({ status: "error", code, message: "" })).toEqual({
        type: "notice",
        notice: { text: "Lookup failed. Click to retry.", retry: true },
      });
    }
    expect(lookupView({ status: "skipped", reason: "company" })).toEqual({ type: "hidden" });
  });
});

describe("explainView", () => {
  it("renders haken's markdown and names the provider", () => {
    const view = explainView(golden("explain-serendipity"));
    expect(view).toMatchObject({ type: "markdown", provider: "zhipu_flash4" });
    expect(explainView(golden("explain-sentence")).type).toBe("markdown");
  });

  it("states why an explanation failed", () => {
    expect(explainView(golden("explain-lookup-off"))).toEqual({
      type: "notice",
      notice: { text: "Check global sharing and sharing for lookups.", retry: false },
    });
    expect(explainView({ status: "error", code: "explain_quota", message: "" })).toEqual({
      type: "notice",
      notice: { text: "Explanation quota reached. Try again later.", retry: false },
    });
  });

  it("splits explanation markdown into text-only blocks", () => {
    const view = explainView(golden("explain-serendipity"));
    if (view.type !== "markdown") throw new Error("expected markdown");
    const blocks = markdownBlocks(view.markdown);
    expect(blocks[0]).toEqual({ type: "heading", runs: [{ text: "释义", bold: false }] });
    expect(
      blocks.some((block) => block.type === "item" && block.runs.some((run) => run.bold)),
    ).toBe(true);
  });
});

describe("selection helpers", () => {
  it("pops only for mostly-English selections", () => {
    expect(isMainlyEnglish("serendipity")).toBe(true);
    expect(isMainlyEnglish("The meeting was postponed because of the storm.")).toBe(true);
    expect(isMainlyEnglish("这是一个 test")).toBe(false);
    expect(isMainlyEnglish("  ")).toBe(false);
    expect(isMainlyEnglish("12345")).toBe(false);
  });

  it("finds the sentence around a selection and splits a sentence into words", () => {
    expect(
      sentenceAround(
        "It rained. Finding that old letter was pure serendipity. Then we left.",
        "serendipity",
      ),
    ).toBe("Finding that old letter was pure serendipity.");
    expect(sentenceAround("serendipity", "serendipity")).toBeUndefined();
    expect(splitSentence("Don't take off.").filter((piece) => piece.word)).toEqual([
      { text: "Don't", word: true },
      { text: "take", word: true },
      { text: "off", word: true },
    ]);
  });
});

describe("composeView", () => {
  // Model output differs on every run, so golden samples are checked for shape only (golden/README.md).
  const result = (outcome: StudyOutcome) => {
    const view = composeView(outcome);
    if (view.type !== "result") throw new Error("not a result");
    return view.result;
  };
  const raw = (outcome: StudyOutcome) => {
    if (outcome.status !== "ok") throw new Error("not ok");
    return outcome.data as {
      options: Array<{ text: string; tone: string }>;
      changes: Array<unknown>;
      expressions: Array<unknown>;
      provider: string;
    };
  };

  it("reads both golden answers into options, changes and expressions", () => {
    for (const [name, mode] of [
      ["compose-to-en", "to_en"],
      ["compose-polish", "polish"],
    ] as const) {
      const sample = golden(name);
      const data = raw(sample);
      const view = result(sample);
      expect(view.mode, name).toBe(mode);
      expect(
        view.options.map((option) => [option.text, option.tone]),
        name,
      ).toEqual(data.options.map((option) => [option.text, option.tone]));
      expect(
        view.options.every((option) => /^(Casual|Neutral|Formal|Concise)$/u.test(option.toneLabel)),
        name,
      ).toBe(true);
      expect(view.changes, name).toHaveLength(data.changes.length);
      expect(view.expressions, name).toHaveLength(data.expressions.length);
      expect(view.provider, name).toBe(data.provider);
    }
    expect(result(golden("compose-to-en")).changes).toEqual([]);
    expect(result(golden("compose-polish")).changes.length).toBeGreaterThan(0);
  });

  it("notes where each expression came from: a change, else an option's tone, else the mode", () => {
    const view = result({
      status: "ok",
      data: {
        mode: "polish",
        options: [{ text: "I strongly agree, but let's dig deeper.", tone: "casual" }],
        changes: [{ from: "very agree", to: "strongly agree", why_zh: "very 不能修饰动词" }],
        expressions: [
          { en: "strongly agree", zh: "强烈同意" },
          { en: "Dig deeper", zh: "深挖" },
          { en: "on the same page", zh: "看法一致" },
        ],
      },
    });
    expect(view.expressions.map((item) => item.note)).toEqual([
      "[expr] very 不能修饰动词",
      "[expr] casual",
      "[expr] polish",
    ]);
  });

  it("explains each failure, retrying only the ones that may pass next time", () => {
    expect(composeView(golden("compose-task-off"))).toEqual({
      type: "notice",
      notice: { text: "No model is configured for writing in English", retry: false },
    });
    expect(composeView(golden("compose-invalid-input"))).toMatchObject({
      notice: { retry: false },
    });
    expect(composeView({ status: "skipped", reason: "company" })).toMatchObject({
      notice: { text: "Unavailable on intranet and company pages", retry: false },
    });
    for (const code of ["compose_timeout", "compose_failed", "haken_timeout"]) {
      expect(composeView({ status: "error", code, message: "" }), code).toMatchObject({
        notice: { retry: true },
      });
    }
    expect(composeView({ status: "ok", data: { mode: "to_en", options: [] } })).toMatchObject({
      notice: { retry: true },
    });
  });
});
