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

describe("划词学英语", () => {
  it("英文选区才查词，并取所在句子当语境", () => {
    expect(isMainlyEnglish("serendipity")).toBe(true);
    expect(isMainlyEnglish("机缘巧合")).toBe(false);
    expect(sentenceAround("Hi there. It was pure serendipity! Bye.", "serendipity")).toBe(
      "It was pure serendipity!",
    );
  });

  it("查词卡片带音标、释义与译文；整句不带音标", () => {
    expect(lookupView(ok("lookup-serendipity"))).toEqual({
      card: {
        kind: "word",
        text: "serendipity",
        phonetics: "英 /ˌsɛr(ə)nˈdɪpɪti/  美 /ˌsɛrənˈdɪpədi/",
        senses: [
          { pos: "noun", zh: "机缘凑巧", en: "luck" },
          { pos: "noun", zh: "巧事", en: "unplanned event" },
        ],
        translation: "机缘巧合",
        translationNotice: null,
      },
    });
    const sentence = lookupView(ok("lookup-sentence"));
    expect("card" in sentence && sentence.card.phonetics).toBe("");
  });

  it("连不上电脑、haken 不可用与站点跳过都给出提示", () => {
    expect(lookupView(null)).toEqual({ notice: "连不上电脑，划词学英语暂不可用（不影响浏览）" });
    expect(lookupView(parseStudyOutcome({ status: "error", code: "haken_missing" }))).toEqual({
      notice: "电脑上没装 haken，划词学英语不可用",
    });
    expect(composeView(parseStudyOutcome({ status: "skipped", reason: "company" }))).toEqual({
      notice: "公司页面不查词",
    });
    expect(explainView(parseStudyOutcome({ status: "error", code: "explain_quota" }))).toEqual({
      notice: "讲解额度用完，稍后再试",
    });
  });

  it("讲解拆成段落，中转英带语气与可存的表达", () => {
    const explained = explainView(ok("explain-serendipity"));
    expect("markdown" in explained && markdownBlocks(explained.markdown)[0]).toEqual({
      type: "heading",
      text: "释义",
    });
    const composed = composeView(ok("compose-polish"));
    expect("result" in composed && composed.result.options[0]?.toneLabel).toBe("正式");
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
      toneLabel: "口语",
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
    expect(composeScreen(failed, quick)).toEqual({
      result: quick,
      loading: false,
      notice: "生成超时，稍后再试",
    });
    expect(composeScreen(failed, null)).toEqual({
      result: null,
      loading: false,
      notice: "生成超时，稍后再试",
    });
  });
});

describe("公开包预设", () => {
  it("同样的错误码给出不带工具名的提示，讲解超时不当成工具故障", () => {
    const own = { ...ownerPresets };
    Object.assign(ownerPresets, publicPresets);
    try {
      const error = (code: string) => parseStudyOutcome({ status: "error", code });
      expect(lookupView(error("haken_missing"))).toEqual({
        notice: "电脑上没装查词工具，划词学英语不可用",
      });
      expect(lookupView(error("lookup_denied"))).toEqual({
        notice: "暂时无法查询：查词工具未开启翻译外发",
      });
      expect(explainView(error("explain_timeout"))).toEqual({ notice: "讲解超时" });
      expect(composeView(error("compose_task_off"))).toEqual({
        notice: "查词工具没有绑定讲解模型",
      });
    } finally {
      Object.assign(ownerPresets, own);
    }
  });
});
