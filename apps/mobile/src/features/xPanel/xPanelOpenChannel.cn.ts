import { X_PANEL_AVAILABLE } from "./xPanelAvailable.cn";
import { isWebUrl } from "./xPanelLinks.cn";

export interface PendingXPanelOpen {
  readonly id: number;
  readonly url: string;
}

type OpenListener = (url: string) => void;
type TabNavigator = () => boolean;
type ReturnHandler = () => boolean;

const AUTH_HOSTS = new Set([
  "accounts.google.com",
  "appleid.apple.com",
  "login.microsoftonline.com",
  "login.live.com",
  "auth.openai.com",
  "login.openai.com",
  "sso.amazonaws.com",
]);
const AUTH_HOST_SUFFIXES = [".auth0.com", ".okta.com", ".oktapreview.com", ".okta-emea.com"];
const AUTH_PATH_PATTERN =
  /(?:^|\/)(?:oauth2?|authorize)(?:\/|$)|^\/login\/(?:device|oauth)(?:\/|$)/i;

let nextId = 1;
let pending: PendingXPanelOpen | null = null;
let navigator: TabNavigator | null = null;
let returnHandler: ReturnHandler | null = null;
const listeners = new Set<OpenListener>();
const returnListeners = new Set<() => void>();

/** 登录 / OAuth / 设备授权链接在系统 WebView 里常被拒或无法回传，仍交回系统浏览器。 */
export function isAuthWebUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (AUTH_HOSTS.has(host) || AUTH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  return AUTH_PATH_PATTERN.test(parsed.pathname);
}

/** 注册切换到内置浏览器 tab 的动作；返回 false 表示当前环境不可切（如已隐藏）。 */
export function registerXPanelNavigator(next: TabNavigator): () => void {
  navigator = next;
  return () => {
    if (navigator === next) navigator = null;
  };
}

/** 记录从会话等页面跳转进来时的一次性返回动作，供浏览器退到头时回到原页面。 */
export function setXPanelReturnHandler(next: ReturnHandler | null): void {
  returnHandler = next;
  for (const listener of returnListeners) listener();
}

/** iOS 没有系统返回键，工具栏后退键要跟着返回记录点亮。 */
export function subscribeXPanelReturn(listener: () => void): () => void {
  returnListeners.add(listener);
  return () => {
    returnListeners.delete(listener);
  };
}

export function hasXPanelReturnHandler(): boolean {
  return returnHandler !== null;
}

export function clearXPanelReturnHandler(): void {
  setXPanelReturnHandler(null);
}

/** 执行并清空一次性返回动作；未登记时返回 false。 */
export function returnFromXPanel(): boolean {
  const handler = returnHandler;
  clearXPanelReturnHandler();
  return handler !== null && handler();
}

/** 已挂载的浏览器面板订阅即时打开请求。 */
export function subscribeXPanelOpen(listener: OpenListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 首次挂载读取初始标签时只窥视不清空，避免 StrictMode 双调丢请求。 */
export function peekPendingXPanelUrl(): PendingXPanelOpen | null {
  return pending;
}

/** 仅当仍是同一条请求时清空，避免误删渲染与 effect 之间新到的链接。 */
export function consumePendingXPanelUrl(id: number): void {
  if (pending?.id === id) pending = null;
}

/** 取出并清空尚未消费的待打开链接。 */
export function takePendingXPanelUrl(): string | null {
  const current = pending;
  pending = null;
  return current?.url ?? null;
}

/**
 * 尝试把普通 http(s) 链接交给内置浏览器面板并新开标签。
 * 返回 false 时调用方应回退到系统浏览器（非 http(s)、认证链接、未挂载导航器或 tab 被隐藏）。
 */
export function openInXPanel(url: string, available = X_PANEL_AVAILABLE): boolean {
  if (!available || !isWebUrl(url) || isAuthWebUrl(url) || navigator === null) return false;
  if (listeners.size > 0) {
    if (!navigator()) return false;
    for (const listener of listeners) listener(url);
    return true;
  }
  const request: PendingXPanelOpen = { id: nextId++, url };
  pending = request;
  if (!navigator()) {
    if (pending?.id === request.id) pending = null;
    return false;
  }
  return true;
}

/** 仅供单测重置模块状态。 */
export function resetXPanelOpenChannelForTests(): void {
  pending = null;
  navigator = null;
  returnHandler = null;
  listeners.clear();
  returnListeners.clear();
  nextId = 1;
}
