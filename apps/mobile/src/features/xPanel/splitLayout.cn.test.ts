import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SPLIT,
  parseSplitPreference,
  splitBrowserLength,
  splitDirection,
} from "./splitLayout.cn";

describe("splitDirection", () => {
  it("iPad mini 横屏左右分、竖屏上下分", () => {
    expect(splitDirection({ width: 1133, height: 744 }, 24)).toBe("side");
    expect(splitDirection({ width: 744, height: 1133 }, 24)).toBe("stack");
  });

  it("横向放不下两列时改上下分，都放不下就不分", () => {
    expect(splitDirection({ width: 700, height: 690 }, 24)).toBe("stack");
    // 扣掉顶部安全区后会话窗格不足 420，就不分。
    expect(splitDirection({ width: 700, height: 670 }, 24)).toBe(null);
    expect(splitDirection({ width: 700, height: 500 }, 24)).toBe(null);
    expect(splitDirection({ width: 375, height: 1000 }, 24)).toBe(null);
  });

  it("尺寸或安全区读不出数时不分", () => {
    expect(splitDirection({ width: 1133, height: Number.NaN }, 24)).toBe(null);
    expect(splitDirection({ width: 1133, height: 744 }, Number.NaN)).toBe(null);
  });
});

describe("splitBrowserLength", () => {
  it("按比例分，两列都不小于下限", () => {
    expect(splitBrowserLength("side", 1000, 0.5)).toBe(500);
    expect(splitBrowserLength("side", 1133, 0.1)).toBe(420);
    expect(splitBrowserLength("side", 1133, 0.9)).toBe(1133 - 375);
  });
});

describe("parseSplitPreference", () => {
  it("读回记住的值，坏数据退回默认", () => {
    const saved = { full: "chat", side: 0.4, stack: 0.7 };
    expect(parseSplitPreference(saved)).toEqual(saved);
    expect(parseSplitPreference(null)).toEqual(DEFAULT_SPLIT);
    expect(parseSplitPreference({ full: "yes", side: 2, stack: Number.NaN })).toEqual(
      DEFAULT_SPLIT,
    );
  });
});
