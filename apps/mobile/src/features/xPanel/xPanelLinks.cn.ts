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

export function isWebUrl(url: string) {
  const protocol = parse(url)?.protocol;
  return protocol === "https:" || protocol === "http:";
}
