export const X_PANEL_HOME_URL = "https://x.com/home";

const X_HOSTS = ["x.com", "twitter.com", "twimg.com"];

function isXHost(hostname: string) {
  const host = hostname.toLowerCase();
  return X_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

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

/** 新窗口链接（`target=_blank`，X 的站外链接都走这里）：X 自己的留在面板，其余网页交给系统浏览器。 */
export function xPanelNewWindowAction(url: string): "panel" | "external" | "ignore" {
  const parsed = parse(url);
  if (parsed?.protocol !== "https:" && parsed?.protocol !== "http:") return "ignore";
  return isXHost(parsed.hostname) ? "panel" : "external";
}
