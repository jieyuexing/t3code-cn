import { desktopUserAgent } from "./xPanelLinks.cn";

export const PLATFORM_PAGE_SCRIPT = "";

export const TOOLBAR_BACK_RETURNS = false;

export const DEVICE_NOUN = "手机";

export const LOAD_STALL_MS: number | null = null;

export function xPanelWebViewProps(options: {
  readonly desktop: boolean;
  readonly mobileUserAgent: string | null;
}) {
  // 只有用户在这个标签点了「桌面版网站」才换 UA，默认 UA 不动。
  return options.desktop ? { userAgent: desktopUserAgent(options.mobileUserAgent) } : {};
}
