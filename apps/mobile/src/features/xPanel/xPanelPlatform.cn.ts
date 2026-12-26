import type { WebViewProps } from "react-native-webview";

import { IOS_LONG_PRESS_SCRIPT } from "./pageScripts.cn";

/** iOS 与单测的平台差异；安卓用 xPanelPlatform.cn.android.ts。 */
export const PLATFORM_PAGE_SCRIPT = IOS_LONG_PRESS_SCRIPT;

/** 没有系统返回键：网页退到头后，工具栏后退键接着退回跳来前的会话页。 */
export const TOOLBAR_BACK_RETURNS = true;

export const DEVICE_NOUN = "设备";

/** 首帧遮罩最多盖这么久，之后揭开并给出提示和诊断。 */
export const LOAD_STALL_MS: number | null = 10_000;

// 系统默认的手机版 UA 补上 `Safari/`：X 把没有它的 iOS UA 当内嵌浏览器并跳去 x-safari-https:。
// 别加 `Version/`，否则进它的第二道检查；不用 applicationNameForUserAgent，组件回收复用后它会残留。
const IPAD_USER_AGENT =
  "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1";
const IPHONE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1";

export function xPanelWebViewProps(options: {
  readonly desktop: boolean;
  readonly mobileUserAgent: string | null;
  readonly isPad: boolean;
}) {
  return {
    // WKWebView 按内容模式换 UA，只在创建时生效（换 key 重挂）。iPad 默认是桌面版，所以两种都要写。
    contentMode: options.desktop ? "desktop" : "mobile",
    ...(options.desktop ? {} : { userAgent: options.isPad ? IPAD_USER_AGENT : IPHONE_USER_AGENT }),
    // 摄像头、麦克风由系统按网站询问。
    mediaCapturePermissionGrantType: "prompt",
    allowsInlineMediaPlayback: true,
    allowsBackForwardNavigationGestures: true,
    // 系统链接预览会抢走长按菜单。
    allowsLinkPreview: false,
  } satisfies WebViewProps;
}
