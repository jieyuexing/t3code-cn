import { resolveAddressBarInput } from "@t3tools/shared/preview";

export const X_PANEL_HOME_URL = "https://x.com/home";

function parse(url: string) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * 面板内的导航放不放行。安卓事件不带 `isTopFrame`，按域名外跳会把登录验证码一类 iframe
 * 的跳转也踢出去，所以这里只拦 `twitter://`、`intent://` 这类会拉起 X 客户端的非网页地址。
 */
export function xPanelAllowsLoad(url: string) {
  const scheme = parse(url)?.protocol;
  return (
    scheme === "https:" ||
    scheme === "http:" ||
    scheme === "about:" ||
    scheme === "data:" ||
    scheme === "blob:"
  );
}

/** 新窗口链接（`target=_blank`，X 的站外链接都走这里）：网页在面板内开新标签，其余丢掉。 */
export function xPanelNewWindowAction(url: string): "tab" | "ignore" {
  const protocol = parse(url)?.protocol;
  return protocol === "https:" || protocol === "http:" ? "tab" : "ignore";
}

/** 地址栏输入：像网址的补成网址，其余交给搜索；非网页协议返回 null。 */
export function resolveBrowserAddress(input: string): string | null {
  if (input.trim().length === 0) return null;
  try {
    const url = resolveAddressBarInput(input);
    return xPanelAllowsLoad(url) ? url : null;
  } catch {
    return null;
  }
}

const SYSTEM_SCHEMES: Record<string, string> = {
  "mailto:": "邮件",
  "tel:": "电话",
  "sms:": "短信",
};

export type ExternalLinkAction =
  | { readonly kind: "system"; readonly url: string; readonly label: string }
  | { readonly kind: "web"; readonly url: string }
  | null;

/**
 * 面板拦下的非网页地址怎么办：邮件、电话、短信交给系统；`intent://` 取 `S.browser_fallback_url`
 * （没有时 scheme 为 http(s) 的直接还原成网址）改在面板打开网页版，同 Chrome 装不上应用时的回退。
 * 其余（`twitter://` 一类）返回 null，继续拦下不拉起应用。
 */
export function externalLinkAction(url: string): ExternalLinkAction {
  const scheme = parse(url)?.protocol ?? "";
  const label = SYSTEM_SCHEMES[scheme];
  if (label !== undefined) return { kind: "system", url, label };
  if (scheme !== "intent:") return null;
  const hash = url.indexOf("#Intent;");
  if (hash < 0) return null;
  const extras = url.slice(hash + "#Intent;".length).split(";");
  const extra = (key: string) =>
    extras.find((part) => part.startsWith(`${key}=`))?.slice(key.length + 1);
  const fallback = extra("S.browser_fallback_url");
  let target: string | null = null;
  if (fallback !== undefined) {
    try {
      target = decodeURIComponent(fallback);
    } catch {
      return null;
    }
  } else {
    const intentScheme = extra("scheme");
    if (intentScheme === "https" || intentScheme === "http") {
      target = `${intentScheme}://${url.slice("intent://".length, hash)}`;
    }
  }
  return target !== null && isWebUrl(target) ? { kind: "web", url: target } : null;
}

// Chrome 安卓「桌面版网站」的做法：把 UA 里的安卓设备段换成 Linux 桌面，去掉 WebView 的 Version/4.0 与 Mobile。
const FALLBACK_DESKTOP_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

const WEBVIEW_UA_RE =
  /^Mozilla\/5\.0 \(Linux; Android [\w ./;-]+; wv\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) Version\/4\.0 Chrome\/[\d.]+ Mobile Safari\/[\d.]+$/;

/**
 * 由系统 WebView 的默认 UA 推出桌面 UA，Chrome 版本号跟着设备走。默认 UA 由网页上报、能被伪造，
 * 不是标准 WebView 格式就用固定值。
 */
export function desktopUserAgent(mobileUserAgent: string | null): string {
  if (mobileUserAgent === null || !WEBVIEW_UA_RE.test(mobileUserAgent)) {
    return FALLBACK_DESKTOP_UA;
  }
  return mobileUserAgent
    .replace(/\(Linux; Android[^)]*\)/, "(X11; Linux x86_64)")
    .replace(/ Version\/[\d.]+/, "")
    .replace(/ Mobile(?= |$)/, "");
}

/** 网页要摄像头、麦克风时问用户用的站点与设备名；非网页一律拒绝。 */
export function mediaPermissionSite(
  url: string,
  wants: { readonly audio: boolean; readonly video: boolean },
) {
  const parsed = parse(url);
  if (parsed === null || !isWebUrl(url)) return null;
  const devices = [wants.video || !wants.audio ? "摄像头" : "", wants.audio ? "麦克风" : ""]
    .filter(Boolean)
    .join("和");
  return { origin: parsed.origin, host: parsed.host, devices };
}

export function isWebUrl(url: string) {
  const protocol = parse(url)?.protocol;
  return protocol === "https:" || protocol === "http:";
}
