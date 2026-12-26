import { T3_WORDMARK_PATH } from "@t3tools/client-runtime/state/wrapped";

import { YUEZHAN_MARK } from "../../lib/brand.cn";

/** 月栈图形在自身 viewBox 里着墨的范围。 */
const INK = { x: 16, y: 8.15, width: 68, height: 81.35 };
/* 沿用上游字标盒子的左上角和字高，原生起始页与分享图的摆放代码不用改。 */
const SCALE = 56 / INK.height;
const size = (value: number) => +(value * SCALE).toFixed(4);
const x = (value: number) => +(15.5309 + (value - INK.x) * SCALE).toFixed(4);
const y = (value: number) => +(37 + (value - INK.y) * SCALE).toFixed(4);

/** 只处理 `YUEZHAN_MARK` 用到的绝对指令 M、H、A、Z。 */
export const YUEZHAN_WRAPPED_MARK_PATH = [YUEZHAN_MARK.moon, ...YUEZHAN_MARK.layers]
  .join("")
  .replace(/([MHA])([^MHAZ]*)/g, (_, command: string, args: string) => {
    const n = args.trim().split(/\s+/).map(Number);
    if (command === "M") return `M${x(n[0]!)} ${y(n[1]!)}`;
    if (command === "H") return `H${x(n[0]!)}`;
    return `A${size(n[0]!)} ${size(n[1]!)} ${n[2]} ${n[3]} ${n[4]} ${x(n[5]!)} ${y(n[6]!)}`;
  });

/** 打包产物里要换掉的三处：分享图顶部的字标、字标宽度、紧跟字标的 "Code"。 */
export function wrappedBrandReplacements(name: string): ReadonlyArray<readonly [string, string]> {
  return [
    [T3_WORDMARK_PATH, YUEZHAN_WRAPPED_MARK_PATH],
    ["w:94.3941,h:56", `w:${size(INK.width)},h:56`],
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
