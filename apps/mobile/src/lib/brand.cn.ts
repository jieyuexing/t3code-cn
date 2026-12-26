/**
 * fork 自建安卓发行版的独立品牌「月栈」。构建配置、运行时和图标生成脚本共用，不依赖原生模块。
 * 只有 `APP_VARIANT=production` 且 `T3CODE_MOBILE_BRAND=yuezhan` 时启用。
 */
export const YUEZHAN_BRAND = "yuezhan";
export const YUEZHAN_APP_NAME = "Yuezhan";
export const YUEZHAN_APP_NAME_ZH = "月栈";

/** 构建期判定，app.config 与 Metro 共用；不设 `APP_VARIANT` 按正式版算。 */
export function isYuezhanBuild(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    (env.APP_VARIANT ?? "production") === "production" && env.T3CODE_MOBILE_BRAND === YUEZHAN_BRAND
  );
}

export function yuezhanNameFor(locale: string): string {
  return locale.startsWith("zh") ? YUEZHAN_APP_NAME_ZH : YUEZHAN_APP_NAME;
}

/** 商店条目和评分页属于上游应用；只有自建安卓发行版没有自己的条目。 */
export function hasStoreListingFor(brand: unknown, os: string): boolean {
  return !(os === "android" && brand === YUEZHAN_BRAND);
}

export const YUEZHAN_COLORS = {
  nightTop: "#1B1F4B",
  nightBottom: "#0E1030",
  moon: "#F6C453",
  layer: "#E9ECFF",
} as const;

/** 100×100 网格上的标志：开口朝右上的新月，下面两层圆角横条。 */
export const YUEZHAN_MARK = {
  viewBox: "0 0 100 100",
  moon: "M47.15 8.15A28 28 0 1 0 75.94 46.53A24 24 0 0 1 47.15 8.15Z",
  layers: [
    "M27.75 69H72.25A3.75 3.75 0 0 1 72.25 76.5H27.75A3.75 3.75 0 0 1 27.75 69Z",
    "M19.75 82H80.25A3.75 3.75 0 0 1 80.25 89.5H19.75A3.75 3.75 0 0 1 19.75 82Z",
  ],
} as const;
