import { mSource, type Msg } from "gt-react-native";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { ownerPresets } from "../../lib/ownerPresets.cn";
import { ownerPresets as publicPresets } from "../../lib/ownerPresets.public.cn";
import {
  composeScreen,
  composeView,
  explainView,
  isMainlyChinese,
  isMainlyEnglish,
  lookupView,
  markdownBlocks,
  parseStudyOutcome,
  quickCompose,
  resolveStudyNotice,
  sentenceAround,
} from "./studyLogic.cn";

// 真 haken 的输出样本，与桌面卡片、服务端测试共用。
const golden = (name: string) =>
  JSON.parse(
    NodeFS.readFileSync(
      NodePath.resolve(
        import.meta.dirname,
        "../../../../desktop/src/preview/study/fixtures",
        `${name}.json`,
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
const ok = (name: string) => parseStudyOutcome({ status: "ok", data: golden(name) });
const noticeText = <V extends object>(view: V) =>
  "notice" in view && view.notice != null
    ? { ...view, notice: resolveStudyNotice(view.notice as string | Msg, mSource) }
    : view;

describe("划词学英语", () => {
  it("英文选区才查词，并取所在句子当语境", () => {
    expect(isMainlyEnglish("serendipity")).toBe(true);
    expect(isMainlyEnglish("机缘巧合")).toBe(false);
    expect(sentenceAround("Hi there. It was pure serendipity! Bye.", "serendipity")).toBe(
      "It was pure serendipity!",
    );
  });

  it("查词卡片带音标、释义与译文；整句不带音标", () => {
    expect(lookupView(ok("lookup-serendipity"), mSource)).toEqual({
      card: {
        kind: "word",
        text: "serendipity",
        phonetics: "UK /ˌsɛr(ə)nˈdɪpɪti/  US /ˌsɛrənˈdɪpədi/",
        senses: [
          { pos: "noun", zh: "机缘凑巧", en: "luck" },
          { pos: "noun", zh: "巧事", en: "unplanned event" },
        ],
        translation: "机缘巧合",
        translationNotice: null,
      },
    });
    const sentence = lookupView(ok("lookup-sentence"), mSource);
    expect("card" in sentence && sentence.card.phonetics).toBe("");
  });

  it("连不上电脑、haken 不可用与站点跳过都给出提示", () => {
    expect(noticeText(lookupView(null, mSource))).toEqual({
      notice: "Can’t reach the computer. You can still browse, but language tools are unavailable.",
    });
    expect(
      noticeText(
        lookupView(parseStudyOutcome({ status: "error", code: "haken_missing" }), mSource),
      ),
    ).toEqual({
      notice: "Language tools are unavailable because haken isn’t installed on the computer",
    });
    expect(
      noticeText(composeView(parseStudyOutcome({ status: "skipped", reason: "company" }))),
    ).toEqual({
      notice: "Lookups are unavailable on company pages",
    });
    expect(
      noticeText(explainView(parseStudyOutcome({ status: "error", code: "explain_quota" }))),
    ).toEqual({
      notice: "Explanation quota reached. Try again later.",
    });
  });

  it("讲解拆成段落，中转英带语气与可存的表达", () => {
    const explained = explainView(ok("explain-serendipity"));
    expect("markdown" in explained && markdownBlocks(explained.markdown)[0]).toEqual({
      type: "heading",
      text: "释义",
    });
    const composed = composeView(ok("compose-polish"));
    expect("result" in composed && composed.result.options[0]?.toneLabel).toBe("Formal");
    expect("result" in composed && composed.result.expressions[0]).toEqual({
      en: "strongly agree",
      zh: "强烈同意",
      note: "[expr] 修正语法错误，'very agree' 应改为 'strongly agree'",
    });
  });
});

describe("本机直译与完整版合并", () => {
  const quickOutcome = parseStudyOutcome({
    status: "ok",
    data: {
      schema_version: 1,
      mode: "to_en",
      options: [{ text: "Thanks for sharing.", tone: "neutral", note_zh: "本机直译" }],
      changes: [],
      expressions: [],
      provider: "apple",
    },
  });
  const quick = quickCompose(quickOutcome);

  it("只有中文为主的文字才要直译", () => {
    expect(isMainlyChinese("谢谢分享，回头试试")).toBe(true);
    expect(isMainlyChinese("谢谢分享 ok")).toBe(true);
    expect(isMainlyChinese("I am very agree with you.")).toBe(false);
    expect(isMainlyChinese("用 Rust 写的")).toBe(true);
    expect(isMainlyChinese("1234")).toBe(false);
  });

  it("直译只认成功的中转英，失败、跳过、改写模式都当没有", () => {
    expect(quick?.options[0]).toMatchObject({ text: "Thanks for sharing.", note: "本机直译" });
    expect(quickCompose(null)).toBeNull();
    expect(quickCompose(parseStudyOutcome({ status: "skipped", reason: "company" }))).toBeNull();
    expect(
      quickCompose(parseStudyOutcome({ status: "error", code: "haken_outdated", message: "" })),
    ).toBeNull();
    expect(quickCompose(ok("compose-polish"))).toBeNull();
  });

  it("完整版没回来时先显示直译，没有直译就只显示生成中", () => {
    expect(composeScreen(undefined, quick)).toMatchObject({ result: quick, loading: true });
    expect(composeScreen(undefined, null)).toEqual({ result: null, loading: true, notice: null });
  });

  it("完整版成功：直译留在第一位，同样的说法去重，说明与表达来自完整版", () => {
    const full = composeView(ok("compose-to-en"));
    if (!("result" in full)) throw new Error("fixture must compose");
    const duplicated = parseStudyOutcome({
      status: "ok",
      data: {
        ...golden("compose-to-en"),
        options: [
          { text: "thanks for sharing", tone: "casual", note_zh: "口语" },
          ...(golden("compose-to-en").options as ReadonlyArray<unknown>),
        ],
      },
    });
    const screen = composeScreen(duplicated, quick);
    expect(screen.loading).toBe(false);
    expect(screen.result?.options[0]).toEqual({
      text: "Thanks for sharing.",
      toneLabel: "Casual",
      note: "本机直译 · 口语",
    });
    expect(screen.result?.options.map((option) => option.text)).toEqual([
      "Thanks for sharing.",
      ...full.result.options.map((option) => option.text),
    ]);
    expect(screen.result?.expressions).toEqual(full.result.expressions);
    expect(composeScreen(ok("compose-to-en"), null).result).toEqual(full.result);
  });

  it("不同词界与疑问语气不能合并", () => {
    const variants = ["Nowhere", "Now here", "Now here?"];
    const response = parseStudyOutcome({
      status: "ok",
      data: { mode: "to_en", options: variants.map((text) => ({ text, tone: "neutral" })) },
    });
    expect(composeScreen(response, quick).result?.options.map(({ text }) => text)).toEqual([
      "Thanks for sharing.",
      ...variants,
    ]);
  });

  it("完整版失败：保留直译并给出失败说明；没有直译就只显示说明", () => {
    const failed = parseStudyOutcome({ status: "error", code: "compose_timeout", message: "" });
    expect(noticeText(composeScreen(failed, quick))).toEqual({
      result: quick,
      loading: false,
      notice: "Generation timed out. Try again later.",
    });
    expect(noticeText(composeScreen(failed, null))).toEqual({
      result: null,
      loading: false,
      notice: "Generation timed out. Try again later.",
    });
  });
});

describe("公开包预设", () => {
  it("同样的错误码给出不带工具名的提示，讲解超时不当成工具故障", () => {
    const own = { ...ownerPresets };
    Object.assign(ownerPresets, publicPresets);
    try {
      const error = (code: string) => parseStudyOutcome({ status: "error", code });
      expect(noticeText(lookupView(error("haken_missing"), mSource))).toEqual({
        notice:
          "Language tools are unavailable because the lookup tool isn’t installed on the computer",
      });
      expect(noticeText(lookupView(error("lookup_denied"), mSource))).toEqual({
        notice: "Lookup is unavailable because outbound translation is disabled in the lookup tool",
      });
      expect(noticeText(explainView(error("explain_timeout")))).toEqual({
        notice: "Explanation timed out",
      });
      expect(noticeText(composeView(error("compose_task_off")))).toEqual({
        notice: "No explanation model is configured in the lookup tool",
      });
    } finally {
      Object.assign(ownerPresets, own);
    }
  });
});
