import { describe, expect, it } from "vite-plus/test";

import upstreamZh from "./translations/zh.json";
import { withCnTranslations } from "./translationsOverlay.cn";

// 与 initializeI18n.ts 的上游目录一致：按语言 require translations/ 下的 JSON。
const loadUpstream = async (locale: string): Promise<unknown> =>
  locale === "zh" ? require("./translations/zh.json") : {};

// GT 键：fork 自有的 "Reply options"（translations-cn/）与上游的 "Cancel"（translations/）。
const FORK_KEY = "2d705b1e842271fd";
const UPSTREAM_KEY = "744985ab3a0d1e4e";

describe("移动端翻译叠加", () => {
  it("中文目录同时带上 fork 键与上游键", async () => {
    const catalog = (await withCnTranslations(loadUpstream)("zh")) as Record<string, unknown>;
    expect(catalog[FORK_KEY]).toBe("回复里的选项");
    expect(catalog[UPSTREAM_KEY]).toBe("取消");
    expect(Object.keys(catalog).length).toBeGreaterThan(Object.keys(upstreamZh).length);
  });

  it("同键以上游译文为准", async () => {
    const catalog = (await withCnTranslations(async () => ({ [FORK_KEY]: "上游译文" }))(
      "zh",
    )) as Record<string, unknown>;
    expect(catalog[FORK_KEY]).toBe("上游译文");
  });

  it("英文不加载叠加目录", async () => {
    expect(await withCnTranslations(async () => ({}))("en")).toEqual({});
  });
});
