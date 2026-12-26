// 从 src/lib/brand.cn.ts 的几何和颜色重建 assets/brand-yuezhan/。
// 用法（仓库根）：node apps/mobile/scripts/generate-yuezhan-brand.mjs
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import { YUEZHAN_COLORS, YUEZHAN_MARK } from "../src/lib/brand.cn.ts";

const sharp = NodeModule.createRequire(new URL("../../../scripts/package.json", import.meta.url))(
  "sharp",
);
const outputDir = NodeURL.fileURLToPath(new URL("../assets/brand-yuezhan/", import.meta.url));

const paths = (moon, layer) =>
  [
    `<path fill="${moon}" d="${YUEZHAN_MARK.moon}"/>`,
    ...YUEZHAN_MARK.layers.map((d) => `<path fill="${layer}" d="${d}"/>`),
  ].join("");

/** `scale` 是标志的 100×100 网格占画布边长的比例。 */
function svg({ width, height = width, scale, moon, layer, background = false }) {
  const size = Math.min(width, height) * scale;
  const transform = `translate(${(width - size) / 2} ${(height - size) / 2}) scale(${size / 100})`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    background
      ? `<defs><linearGradient id="night" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${YUEZHAN_COLORS.nightTop}"/><stop offset="1" stop-color="${YUEZHAN_COLORS.nightBottom}"/></linearGradient></defs><rect width="${width}" height="${height}" fill="url(#night)"/>`
      : "",
    scale ? `<g transform="${transform}">${paths(moon, layer)}</g>` : "",
    "</svg>\n",
  ].join("");
}

const color = { moon: YUEZHAN_COLORS.moon, layer: YUEZHAN_COLORS.layer };
const white = { moon: "#FFFFFF", layer: "#FFFFFF" };
// 自适应图标的可见安全区是画布中心直径 66/108 的圆，0.6 能让标志四角都落在圆内。
const assets = {
  icon: { width: 1024, scale: 0.72, background: true, ...color },
  "adaptive-foreground": { width: 432, scale: 0.6, ...color },
  "adaptive-background": { width: 432, scale: 0, background: true },
  monochrome: { width: 432, scale: 0.6, ...white },
  "notification-icon": { width: 96, scale: 1, ...white },
  // 应用内圆角图块（BrandMark）。
  "app-mark": { width: 180, scale: 0.74, background: true, ...color },
  // 欢迎动画的标志图层，尺寸与上游 welcome-motion/mark.png 相同。
  "welcome-mark": { width: 420, height: 324, scale: 1, ...color },
  // 浅色欢迎页底色接近白色，浅色横条会看不见，换成夜空深色。
  "welcome-mark-light": {
    width: 420,
    height: 324,
    scale: 1,
    moon: "#D99A1B",
    layer: YUEZHAN_COLORS.nightTop,
  },
};

NodeFS.mkdirSync(outputDir, { recursive: true });
NodeFS.writeFileSync(`${outputDir}mark.svg`, svg({ width: 100, scale: 1, ...color }));
for (const [name, options] of Object.entries(assets)) {
  const png = await sharp(Buffer.from(svg(options)))
    .png({ compressionLevel: 9 })
    .toBuffer();
  NodeFS.writeFileSync(`${outputDir}${name}.png`, png);
}
