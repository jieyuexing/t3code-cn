import type { WebViewProps } from "react-native-webview";

import { IOS_LONG_PRESS_SCRIPT } from "./pageScripts.cn";

/** iOS 与单测的平台差异；安卓用 xPanelPlatform.cn.android.ts。 */
export const PLATFORM_PAGE_SCRIPT = IOS_LONG_PRESS_SCRIPT;

/** 没有系统返回键：网页退到头后，工具栏后退键接着退回跳来前的会话页。 */
export const TOOLBAR_BACK_RETURNS = true;

export const DEVICE_NOUN = "设备";

/** 首帧遮罩最多盖这么久，之后揭开并给出提示和诊断。 */
export const LOAD_STALL_MS: number | null = 10_000;

export function xPanelWebViewProps(options: {
  readonly desktop: boolean;
  readonly mobileUserAgent: string | null;
}) {
  return {
    // WKWebView 按内容模式换 UA，只在创建时生效（换 key 重挂）。iPad 默认是桌面版，所以两种都要写。
    contentMode: options.desktop ? "desktop" : "mobile",
    // 摄像头、麦克风由系统按网站询问。
    mediaCapturePermissionGrantType: "prompt",
    allowsInlineMediaPlayback: true,
    allowsBackForwardNavigationGestures: true,
    // 系统链接预览会抢走长按菜单。
    allowsLinkPreview: false,
  } satisfies WebViewProps;
}
