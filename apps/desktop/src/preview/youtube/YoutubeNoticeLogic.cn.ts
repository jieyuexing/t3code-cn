// oxlint-disable effecttsgo/global-timers -- This isolated Electron preload does not run inside an Effect runtime.
export const YOUTUBE_NOTICE_HOST_CHANNEL = "cn-youtube:notice";

export type YoutubeNoticePayload =
  | {
      readonly kind: "youtube-playback-blocked";
      readonly videoId: string;
      readonly currentTimeSeconds: number | null;
    }
  | { readonly kind: "google-login-blocked" }
  | { readonly kind: "clear" };

const YOUTUBE_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "m.youtube.com",
  "music.youtube.com",
]);

const GOOGLE_AUTH_HOSTS = new Set(["accounts.google.com", "accounts.youtube.com"]);

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

const PLAYER_ERROR_SELECTOR = [
  "yt-player-error-message-renderer",
  "#error-screen",
  ".ytp-error",
  ".ytp-error-content-wrap",
  "ytm-player-error-message-renderer",
  ".player-error-message",
].join(", ");

const PLAYER_VIDEO_SELECTOR = [
  "#movie_player video",
  ".html5-video-player video",
  "ytd-player video",
  "ytm-player video",
  "video.html5-main-video",
].join(", ");

const YOUTUBE_BLOCKED_PATTERNS: ReadonlyArray<RegExp> = [
  /sign in to confirm (?:that )?you'?re not a bot/i,
  /confirm (?:that )?you'?re not a bot/i,
  /sign in to confirm your age/i,
  /sign in to confirm.{0,40}bot/i,
  /登录以确认.{0,20}(?:机器人|自动程序|年龄)/,
  /请登录以确认.{0,20}(?:机器人|自动程序)/,
  /登入以確認.{0,20}(?:機器人|自動程式|年齡)/,
  /請登入以確認.{0,20}(?:機器人|自動程式)/,
  /ボットではないことを確認するため/,
];

const GOOGLE_LOGIN_BLOCKED_PATTERNS: ReadonlyArray<RegExp> = [
  /this browser or app may not be secure/i,
  /try using a different browser/i,
  /this browser or app isn't supported/i,
  /此浏览器或应用可能不安全/,
  /请改用其他浏览器|尝试使用其他浏览器/,
  /此瀏覽器或應用程式可能不安全/,
  /請改用其他瀏覽器|嘗試使用其他瀏覽器/,
];

function normalizeText(value: string): string {
  return value.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
}

function videoIdForPage(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host) && host !== "youtu.be") return null;
  const candidate =
    host === "youtu.be"
      ? parsed.pathname.split("/")[1]
      : parsed.pathname === "/watch"
        ? parsed.searchParams.get("v")
        : /^\/(?:shorts|live|embed)\/([^/?#]+)/.exec(parsed.pathname)?.[1];
  return candidate && VIDEO_ID_PATTERN.test(candidate) ? candidate : null;
}

function isElementVisible(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  let current: Element | null = element;
  while (current !== null) {
    if (current.hasAttribute("hidden") || current.getAttribute("aria-hidden") === "true") {
      return false;
    }
    if (view && typeof view.getComputedStyle === "function") {
      const style = view.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    current = current.parentElement;
  }
  return true;
}

function readVisibleGoogleAuthText(doc: Document): string {
  const root =
    doc.querySelector("main, [role='main'], #view_container") ?? doc.body ?? doc.documentElement;
  if (!root) return "";
  const raw =
    typeof (root as HTMLElement).innerText === "string" &&
    (root as HTMLElement).innerText.length > 0
      ? (root as HTMLElement).innerText
      : (root.textContent ?? "");
  return normalizeText(raw);
}

function matchesGoogleLoginBlocked(text: string): boolean {
  if (text.length === 0) return false;
  if (GOOGLE_LOGIN_BLOCKED_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if (/couldn't sign you in/i.test(text) && /(?:secure|browser|supported)/i.test(text)) {
    return true;
  }
  if (/无法登录/.test(text) && /(?:浏览器|安全)/.test(text)) return true;
  if (/無法登入/.test(text) && /(?:瀏覽器|安全)/.test(text)) return true;
  return false;
}

function readPlayerPlaybackState(doc: Document): {
  readonly activelyPlaying: boolean;
  readonly currentTimeSeconds: number | null;
} {
  const videos = [...doc.querySelectorAll<HTMLVideoElement>(PLAYER_VIDEO_SELECTOR)];
  const activelyPlaying = videos.some(
    (video) => video.readyState >= 2 && !video.paused && !video.ended,
  );
  let currentTimeSeconds: number | null = null;
  for (const video of videos) {
    if (Number.isFinite(video.currentTime) && video.currentTime > 0) {
      currentTimeSeconds = Math.floor(video.currentTime);
      break;
    }
  }
  return { activelyPlaying, currentTimeSeconds };
}

export function inspectYoutubePageState(doc: Document, href: string): YoutubeNoticePayload {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return { kind: "clear" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { kind: "clear" };
  }
  const host = parsed.hostname.toLowerCase();

  if (GOOGLE_AUTH_HOSTS.has(host)) {
    return matchesGoogleLoginBlocked(readVisibleGoogleAuthText(doc))
      ? { kind: "google-login-blocked" }
      : { kind: "clear" };
  }

  const videoId = videoIdForPage(parsed);
  if (!videoId) {
    return { kind: "clear" };
  }

  const { activelyPlaying, currentTimeSeconds } = readPlayerPlaybackState(doc);
  if (activelyPlaying) {
    return { kind: "clear" };
  }

  const errorContainers = doc.querySelectorAll(PLAYER_ERROR_SELECTOR);
  for (const container of errorContainers) {
    if (!isElementVisible(container)) continue;
    const text = normalizeText(container.textContent ?? "");
    if (text.length === 0) continue;
    if (YOUTUBE_BLOCKED_PATTERNS.some((pattern) => pattern.test(text))) {
      const owner = container.closest("ytd-watch-flexy[video-id]");
      if (owner && owner.getAttribute("video-id") !== videoId) continue;
      return { kind: "youtube-playback-blocked", videoId, currentTimeSeconds };
    }
  }

  return { kind: "clear" };
}

function isTargetHost(href: string): boolean {
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return YOUTUBE_HOSTS.has(host) || host === "youtu.be" || GOOGLE_AUTH_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function installYoutubeNoticeObserver(
  sendToHost: (channel: string, payload: YoutubeNoticePayload) => void,
  targetWindow: Window = window,
  targetDocument: Document = document,
): () => void {
  let isTop = false;
  try {
    isTop = targetWindow === targetWindow.top;
  } catch {
    isTop = false;
  }
  if (!isTop || !isTargetHost(targetWindow.location.href)) {
    return () => {};
  }

  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSerialized = "";

  const emitNow = () => {
    if (disposed) return;
    const payload = inspectYoutubePageState(targetDocument, targetWindow.location.href);
    const serialized = JSON.stringify(payload);
    if (serialized === lastSerialized) return;
    lastSerialized = serialized;
    sendToHost(YOUTUBE_NOTICE_HOST_CHANNEL, payload);
  };

  const scheduleCheck = () => {
    if (disposed || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      emitNow();
    }, 180);
  };

  const onVideoEvent = (event: Event) => {
    if (event.target instanceof HTMLVideoElement) scheduleCheck();
  };

  const observer = new MutationObserver((changes) => {
    // 播放进度条会逐帧改样式，只检查与错误提示相关的属性变化。
    if (
      changes.some(
        (change) =>
          change.type !== "attributes" ||
          (change.target instanceof Element &&
            (change.target.matches(PLAYER_ERROR_SELECTOR) ||
              change.target.querySelector(PLAYER_ERROR_SELECTOR))),
      )
    ) {
      scheduleCheck();
    }
  });
  const startObserving = () => {
    if (disposed) return;
    if (targetDocument.documentElement) {
      observer.observe(targetDocument.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden", "style", "aria-hidden", "class", "video-id"],
      });
    }
    emitNow();
  };

  targetWindow.addEventListener("yt-navigate-finish", scheduleCheck);
  targetWindow.addEventListener("popstate", scheduleCheck);
  targetWindow.addEventListener("hashchange", scheduleCheck);
  targetDocument.addEventListener("playing", onVideoEvent, true);
  targetDocument.addEventListener("loadeddata", onVideoEvent, true);
  targetDocument.addEventListener("error", onVideoEvent, true);
  targetDocument.addEventListener("emptied", onVideoEvent, true);

  if (targetDocument.readyState === "loading") {
    targetDocument.addEventListener("DOMContentLoaded", startObserving, { once: true });
  } else {
    startObserving();
  }

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    observer.disconnect();
    targetDocument.removeEventListener("DOMContentLoaded", startObserving);
    targetWindow.removeEventListener("yt-navigate-finish", scheduleCheck);
    targetWindow.removeEventListener("popstate", scheduleCheck);
    targetWindow.removeEventListener("hashchange", scheduleCheck);
    targetDocument.removeEventListener("playing", onVideoEvent, true);
    targetDocument.removeEventListener("loadeddata", onVideoEvent, true);
    targetDocument.removeEventListener("error", onVideoEvent, true);
    targetDocument.removeEventListener("emptied", onVideoEvent, true);
    targetWindow.removeEventListener("pagehide", cleanup);
  };

  targetWindow.addEventListener("pagehide", cleanup, { once: true });
  return cleanup;
}
