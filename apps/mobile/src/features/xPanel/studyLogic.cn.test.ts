import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  composeView,
  explainView,
  isMainlyEnglish,
  lookupView,
  markdownBlocks,
  parseStudyOutcome,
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
