import { msg } from "gt-i18n";
import { afterEach, describe, expect, it } from "@effect/vitest";

import "../platform/intlPolyfills.ts";
import { applyLanguage, m } from "./messages.ts";
import { withCnTranslations } from "./translationsOverlay.cn.ts";

describe("mobile-nitro 翻译叠加", () => {
  afterEach(async () => {
    await applyLanguage("en", []);
  });

  it("切到中文后 fork 键与上游键都能翻译", async () => {
    await applyLanguage("zh", []);
    expect(m(msg("Reply options"))).toBe("回复里的选项");
    expect(m(msg("Cancel"))).toBe("取消");
  });

  it("同键以上游译文为准", async () => {
    const load = withCnTranslations(async () => ({ "2d705b1e842271fd": "上游译文" }));
    const catalog = (await load("zh")) as Record<string, unknown>;
    expect(catalog["2d705b1e842271fd"]).toBe("上游译文");
  });
});
