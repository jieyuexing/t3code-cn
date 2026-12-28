// 从 src/lib/brand.cn.ts 的几何和颜色重建 assets/brand-yuezhan/。
// 用法（仓库根）：node apps/mobile/scripts/generate-yuezhan-brand.mjs
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import {
  YUEZHAN_COLORS,
  YUEZHAN_MARK,
  YUEZHAN_NOTIFICATION_VIEWPORT,
} from "../src/lib/brand.cn.ts";

const sharp = NodeModule.createRequire(new URL("../../../scripts/package.json", import.meta.url))(
  "sharp",
);
const outputDir = NodeURL.fileURLToPath(new URL("../assets/brand-yuezhan/", import.meta.url));
const { background, foreground } = YUEZHAN_COLORS;
const { gridSize, path } = YUEZHAN_MARK;

function svg({ width, height = width, viewBox = `0 0 ${width} ${height}`, body, crisp = true }) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}"${crisp ? ' shape-rendering="crispEdges"' : ""}>`,
    body,
    "</svg>\n",
  ].join("");
}

const rect = (width, height) => `<rect width="${width}" height="${height}" fill="${background}"/>`;
const mark = (fill = foreground) => `<path fill="${fill}" d="${path}"/>`;

function centeredMark({ width, height = width, cell, fill, opaque = false }) {
  const size = gridSize * cell;
  const transform = `translate(${(width - size) / 2} ${(height - size) / 2}) scale(${cell})`;
  return svg({
    width,
    height,
    body: `${opaque ? rect(width, height) : ""}<g transform="${transform}">${mark(fill)}</g>`,
  });
}

const notification = YUEZHAN_NOTIFICATION_VIEWPORT;
// 通知栏有低于原稿网格的分辨率，保留亚像素覆盖以显示一格宽的细线。
const notificationSvg = svg({
  width: 96,
  viewBox: `${-notification.offset} ${-notification.offset} ${notification.size} ${notification.size}`,
  body: mark(),
  crisp: false,
});
const adaptiveMark = centeredMark({ width: 432, cell: 5 });
const assets = {
  icon: centeredMark({ width: 1024, cell: 22, opaque: true }),
  // 着墨边长 160，四角落在直径 264（432 × 66/108）的安全圆内。
  "adaptive-foreground": adaptiveMark,
  "adaptive-background": svg({ width: 432, body: rect(432, 432) }),
  monochrome: adaptiveMark,
  "notification-icon": notificationSvg,
  "app-mark": centeredMark({ width: 180, cell: 4, opaque: true }),
  "welcome-mark": centeredMark({ width: 420, height: 324, cell: 8 }),
  "welcome-mark-light": centeredMark({ width: 420, height: 324, cell: 8, fill: background }),
};

NodeFS.mkdirSync(outputDir, { recursive: true });
NodeFS.writeFileSync(
  `${outputDir}mark.svg`,
  svg({ width: gridSize, body: rect(gridSize, gridSize) + mark() }),
);
for (const [name, source] of Object.entries(assets)) {
  const png = await sharp(Buffer.from(source)).png({ compressionLevel: 9 }).toBuffer();
  NodeFS.writeFileSync(`${outputDir}${name}.png`, png);
}
