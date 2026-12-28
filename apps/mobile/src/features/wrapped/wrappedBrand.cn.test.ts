import { describe, expect, it } from "vite-plus/test";

import { YUEZHAN_MARK } from "../../lib/brand.cn";
import {
  brandWrappedBundle,
  wrappedBrandReplacements,
  YUEZHAN_WRAPPED_MARK_PATH,
} from "./wrappedBrand.cn";
import wrappedBundle from "./wrappedWebBundle.generated.json";

describe("品牌版年度回顾", () => {
  it("保留 F1S 每段横条，着墨范围映射到回顾的 56×56 字标盒", () => {
    const rectangles = [
      ...YUEZHAN_WRAPPED_MARK_PATH.matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)h(-[\d.]+)z/g),
    ];
    expect(rectangles.map(([path]) => path).join("")).toBe(YUEZHAN_WRAPPED_MARK_PATH);
    const original = [...YUEZHAN_MARK.path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)];
    expect(rectangles).toHaveLength(original.length);
    const bounds = rectangles.map(([, left, top, width, height, back], index) => {
      const [, sourceX, sourceY, sourceWidth] = original[index]!;
      expect(Number(left)).toBeCloseTo(15.5309 + (Number(sourceX) - 3) * 1.75);
      expect(Number(top)).toBe(37 + (Number(sourceY) - 3) * 1.75);
      expect(Number(width)).toBe(Number(sourceWidth) * 1.75);
      expect(Number(height)).toBe(1.75);
      expect(Number(back)).toBe(-Number(width));
      return [
        Number(left),
        Number(top),
        Number(left) + Number(width),
        Number(top) + Number(height),
      ];
    });
    expect(Math.min(...bounds.map(([left]) => left!))).toBeCloseTo(15.5309);
    expect(Math.min(...bounds.map(([, top]) => top!))).toBe(37);
    expect(Math.max(...bounds.map(([, , right]) => right!))).toBeCloseTo(71.5309);
    expect(Math.max(...bounds.map(([, , , bottom]) => bottom!))).toBe(93);
  });

  // 生成物重新打包后写法一变，替换会静默失效、上游字标回到品牌版里。
  it("要换的三处在打包产物里各出现一次，换完脚本仍可解析", () => {
    const replacements = wrappedBrandReplacements("Yuezhan");
    for (const [from] of replacements) {
      expect(wrappedBundle.js.split(from)).toHaveLength(2);
    }
    const { js } = brandWrappedBundle(wrappedBundle, "Yuezhan");
    for (const [from, to] of replacements) {
      expect(js).not.toContain(from);
      expect(js).toContain(to);
    }
    expect(() => new Function(js)).not.toThrow();
  });
});
