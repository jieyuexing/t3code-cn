/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */

export type XPanelMenuAction = "bookmarks" | "scripts" | "desktop" | "external";

export interface XPanelHeaderProps {
  readonly bookmarked: boolean;
  /** 当前地址是网页时才能收藏、交给 AI。 */
  readonly web: boolean;
  readonly desktop: boolean;
  readonly onToggleBookmark: () => void;
  readonly onOpenAi: () => void;
  readonly onMenu: (action: XPanelMenuAction) => void;
  /** iPad 分屏时传：动作行画在浏览器列里，带「整屏浏览器」。安卓和 iPhone 不传。 */
  readonly onFullBrowser?: (() => void) | undefined;
  /** iPad 整屏浏览器时传：回到分屏。 */
  readonly onSplit?: (() => void) | undefined;
}

export function xPanelMenu(
  desktop: boolean,
): ReadonlyArray<{ readonly id: XPanelMenuAction; readonly title: string }> {
  return [
    { id: "bookmarks", title: "书签" },
    { id: "scripts", title: "油猴脚本" },
    { id: "desktop", title: desktop ? "改回手机版网站" : "桌面版网站" },
    { id: "external", title: "在系统浏览器打开" },
  ];
}
