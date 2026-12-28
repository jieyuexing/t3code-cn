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
  background: "#000000",
  foreground: "#ffffff",
  notificationAccent: "#767676",
} as const;

/** 官网原版「方轨星芒」F1S。按网格逐行保留原稿的路径。 */
export const YUEZHAN_MARK = {
  gridSize: 38,
  ink: { x: 3, y: 3, size: 32 },
  path: [
    "M3 3h12v1h-12zM17 3h4v1h-4zM23 3h12v1h-12z",
    "M3 4h1v1h-1zM34 4h1v1h-1z",
    "M3 5h1v1h-1zM34 5h1v1h-1z",
    "M3 6h1v1h-1zM6 6h7v1h-7zM18 6h2v1h-2zM25 6h7v1h-7zM34 6h1v1h-1z",
    "M3 7h1v1h-1zM6 7h2v1h-2zM18 7h2v1h-2zM30 7h2v1h-2zM34 7h1v1h-1z",
    "M3 8h1v1h-1zM6 8h1v1h-1zM8 8h4v1h-4zM26 8h4v1h-4zM31 8h1v1h-1zM34 8h1v1h-1z",
    "M3 9h1v1h-1zM6 9h1v1h-1zM8 9h4v1h-4zM26 9h4v1h-4zM31 9h1v1h-1zM34 9h1v1h-1z",
    "M3 10h1v1h-1zM6 10h1v1h-1zM8 10h6v1h-6zM18 10h2v1h-2zM24 10h6v1h-6zM31 10h1v1h-1zM34 10h1v1h-1z",
    "M3 11h1v1h-1zM6 11h1v1h-1zM8 11h6v1h-6zM18 11h2v1h-2zM24 11h6v1h-6zM31 11h1v1h-1zM34 11h1v1h-1z",
    "M3 12h1v1h-1zM6 12h1v1h-1zM10 12h6v1h-6zM18 12h2v1h-2zM22 12h6v1h-6zM31 12h1v1h-1zM34 12h1v1h-1z",
    "M3 13h1v1h-1zM10 13h6v1h-6zM18 13h2v1h-2zM22 13h6v1h-6zM34 13h1v1h-1z",
    "M3 14h1v1h-1zM12 14h14v1h-14zM34 14h1v1h-1z",
    "M12 15h14v1h-14z",
    "M14 16h2v1h-2zM22 16h2v1h-2z",
    "M3 17h1v1h-1zM14 17h2v1h-2zM17 17h4v1h-4zM22 17h2v1h-2zM34 17h1v1h-1z",
    "M3 18h1v1h-1zM6 18h2v1h-2zM10 18h6v1h-6zM17 18h4v1h-4zM22 18h6v1h-6zM30 18h2v1h-2zM34 18h1v1h-1z",
    "M3 19h1v1h-1zM6 19h2v1h-2zM10 19h6v1h-6zM17 19h4v1h-4zM22 19h6v1h-6zM30 19h2v1h-2zM34 19h1v1h-1z",
    "M3 20h1v1h-1zM14 20h2v1h-2zM17 20h4v1h-4zM22 20h2v1h-2zM34 20h1v1h-1z",
    "M14 21h2v1h-2zM22 21h2v1h-2z",
    "M12 22h14v1h-14z",
    "M3 23h1v1h-1zM12 23h14v1h-14zM34 23h1v1h-1z",
    "M3 24h1v1h-1zM10 24h6v1h-6zM18 24h2v1h-2zM22 24h6v1h-6zM34 24h1v1h-1z",
    "M3 25h1v1h-1zM6 25h1v1h-1zM10 25h6v1h-6zM18 25h2v1h-2zM22 25h6v1h-6zM31 25h1v1h-1zM34 25h1v1h-1z",
    "M3 26h1v1h-1zM6 26h1v1h-1zM8 26h6v1h-6zM18 26h2v1h-2zM24 26h6v1h-6zM31 26h1v1h-1zM34 26h1v1h-1z",
    "M3 27h1v1h-1zM6 27h1v1h-1zM8 27h6v1h-6zM18 27h2v1h-2zM24 27h6v1h-6zM31 27h1v1h-1zM34 27h1v1h-1z",
    "M3 28h1v1h-1zM6 28h1v1h-1zM8 28h4v1h-4zM26 28h4v1h-4zM31 28h1v1h-1zM34 28h1v1h-1z",
    "M3 29h1v1h-1zM6 29h1v1h-1zM8 29h4v1h-4zM26 29h4v1h-4zM31 29h1v1h-1zM34 29h1v1h-1z",
    "M3 30h1v1h-1zM6 30h2v1h-2zM18 30h2v1h-2zM30 30h2v1h-2zM34 30h1v1h-1z",
    "M3 31h1v1h-1zM6 31h7v1h-7zM18 31h2v1h-2zM25 31h7v1h-7zM34 31h1v1h-1z",
    "M3 32h1v1h-1zM34 32h1v1h-1z",
    "M3 33h1v1h-1zM34 33h1v1h-1z",
    "M3 34h12v1h-12zM17 34h4v1h-4zM23 34h12v1h-12z",
  ].join(""),
} as const;

export const YUEZHAN_NOTIFICATION_VIEWPORT = {
  size: 36,
  offset: -1,
} as const;
