import { describe, expect, it } from "vite-plus/test";

import { brandWrappedBundle, wrappedBrandReplacements } from "./wrappedBrand.cn";
import wrappedBundle from "./wrappedWebBundle.generated.json";

describe("品牌版年度回顾", () => {
  // 生成物重新打包后写法一变，替换会静默失效、上游字标回到品牌版里。
  it("要换的三处在打包产物里各出现一次，换完脚本仍可解析", () => {
    const replacements = wrappedBrandReplacements("月栈");
    for (const [from] of replacements) {
      expect(wrappedBundle.js.split(from)).toHaveLength(2);
    }
    const { js } = brandWrappedBundle(wrappedBundle, "月栈");
    for (const [from, to] of replacements) {
      expect(js).not.toContain(from);
      expect(js).toContain(to);
    }
    expect(() => new Function(js)).not.toThrow();
  });
});
