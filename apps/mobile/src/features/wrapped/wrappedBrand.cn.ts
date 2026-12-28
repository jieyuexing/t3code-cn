import { T3_WORDMARK_PATH } from "@t3tools/client-runtime/state/wrapped";

import { YUEZHAN_MARK } from "../../lib/brand.cn";

const INK = YUEZHAN_MARK.ink;
/* 沿用上游字标盒子的左上角和字高，原生起始页与分享图的摆放代码不用改。 */
const SCALE = 56 / INK.size;
const size = (value: number) => value * SCALE;

export const YUEZHAN_WRAPPED_MARK_PATH = YUEZHAN_MARK.path.replace(
  /([Mhv])(-?\d+)(?: (-?\d+))?/g,
  (_, command: string, first: string, second?: string) => {
    if (command === "M") {
      return `M${15.5309 + size(Number(first) - INK.x)} ${37 + size(Number(second) - INK.y)}`;
    }
    return `${command}${size(Number(first))}`;
  },
);

/** 打包产物里要换掉的三处：分享图顶部的字标、字标宽度、紧跟字标的 "Code"。 */
export function wrappedBrandReplacements(name: string): ReadonlyArray<readonly [string, string]> {
  return [
    [T3_WORDMARK_PATH, YUEZHAN_WRAPPED_MARK_PATH],
    ["w:94.3941,h:56", `w:${size(INK.size)},h:56`],
    ['"Code",', `${JSON.stringify(name)},`],
  ];
}

/** 网页版回顾是生成好的脚本，只在写出 HTML 前换，上游源码与生成物保持原样。 */
export function brandWrappedBundle<Bundle extends { readonly js: string }>(
  bundle: Bundle,
  name: string,
): Bundle {
  const js = wrappedBrandReplacements(name).reduce(
    (source, [from, to]) => source.replace(from, () => to),
    bundle.js,
  );
  return { ...bundle, js };
}
