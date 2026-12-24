import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

// Mirrors apps/desktop/src/preview/youtube/YoutubeNoticePreload.cn.ts; web cannot import desktop.
const YOUTUBE_NOTICE_HOST_CHANNEL = "cn-youtube:notice";

const YOUTUBE_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "m.youtube.com",
  "music.youtube.com",
]);

const GOOGLE_AUTH_HOSTS = new Set(["accounts.google.com", "accounts.youtube.com"]);

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const MAX_VIDEO_SECONDS = 30 * 24 * 60 * 60;

export type YoutubeGuestNotice =
  | {
      readonly kind: "youtube-playback-blocked";
      readonly videoId: string;
      readonly currentTimeSeconds: number | null;
    }
  | { readonly kind: "google-login-blocked" }
  | { readonly kind: "clear" };

export interface YoutubeFallbackBlockedState {
  readonly kind: "playback-blocked" | "login-blocked";
  readonly videoId: string | null;
  readonly dismissed: boolean;
}

export interface YoutubeTabFallbackEntry {
  readonly lastPublicYoutubeUrl: string | null;
  readonly currentTimeSeconds: number | null;
  readonly blocked: YoutubeFallbackBlockedState | null;
}

interface YoutubeFallbackStoreState {
  readonly byTabId: Readonly<Record<string, YoutubeTabFallbackEntry>>;
  readonly syncNavigationUrl: (runtimeTabId: string, pageUrl: string) => void;
  readonly applyGuestNotice: (
    runtimeTabId: string,
    pageUrl: string,
    notice: YoutubeGuestNotice,
  ) => void;
  readonly dismissBlocked: (runtimeTabId: string) => void;
  readonly clearTab: (runtimeTabId: string) => void;
}

interface ParsedYoutubeVideo {
  readonly videoId: string;
  readonly timeSeconds: number | null;
  readonly host: "www.youtube.com" | "music.youtube.com";
  readonly isShorts: boolean;
}

function safeParseHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

export function parseYoutubeTimeParam(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (/^\d+(?:\.\d+)?s?$/.test(trimmed)) {
    const seconds = Math.floor(Number.parseFloat(trimmed));
    return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= MAX_VIDEO_SECONDS
      ? seconds
      : null;
  }
  const hms = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/.exec(trimmed);
  if (!hms || (hms[1] === undefined && hms[2] === undefined && hms[3] === undefined)) {
    return null;
  }
  const hours = hms[1] ? Number.parseInt(hms[1], 10) : 0;
  const minutes = hms[2] ? Number.parseInt(hms[2], 10) : 0;
  const secs = hms[3] ? Math.floor(Number.parseFloat(hms[3])) : 0;
  const total = hours * 3600 + minutes * 60 + secs;
  return Number.isSafeInteger(total) && total > 0 && total <= MAX_VIDEO_SECONDS ? total : null;
}

function readHashTimeParam(hash: string): number | null {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!cleaned) return null;
  const params = new URLSearchParams(cleaned);
  return parseYoutubeTimeParam(params.get("t"));
}

function parseYoutubeVideoReference(rawUrl: string): ParsedYoutubeVideo | null {
  const parsed = safeParseHttpUrl(rawUrl);
  if (parsed === null) return null;
  const hostname = parsed.hostname.toLowerCase();
  let videoId: string | null = null;
  let isShorts = false;

  if (hostname === "youtu.be") {
    const first = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    if (VIDEO_ID_PATTERN.test(first)) videoId = first;
  } else if (YOUTUBE_HOSTS.has(hostname)) {
    if (parsed.pathname === "/watch") {
      const candidate = parsed.searchParams.get("v") ?? "";
      if (VIDEO_ID_PATTERN.test(candidate)) videoId = candidate;
    } else {
      const match = /^\/(shorts|live|embed)\/([^/?#]+)/.exec(parsed.pathname);
      if (match?.[2] && VIDEO_ID_PATTERN.test(match[2])) {
        videoId = match[2];
        isShorts = match[1] === "shorts";
      }
    }
  }

  if (videoId === null) return null;

  const timeSeconds =
    parseYoutubeTimeParam(parsed.searchParams.get("t")) ??
    parseYoutubeTimeParam(parsed.searchParams.get("start")) ??
    readHashTimeParam(parsed.hash);

  return {
    videoId,
    timeSeconds,
    host: hostname === "music.youtube.com" ? "music.youtube.com" : "www.youtube.com",
    isShorts,
  };
}

/** Strips non-public/tracking params and keeps only the public video ID and time position. */
export function sanitizePublicYoutubeUrl(
  rawUrl: string,
  overrideTimeSeconds?: number | null,
): string | null {
  const parsed = parseYoutubeVideoReference(rawUrl);
  if (parsed === null) return null;
  const override =
    overrideTimeSeconds !== undefined &&
    overrideTimeSeconds !== null &&
    Number.isFinite(overrideTimeSeconds) &&
    overrideTimeSeconds > 0 &&
    overrideTimeSeconds <= MAX_VIDEO_SECONDS
      ? Math.floor(overrideTimeSeconds)
      : null;
  const seconds = override ?? parsed.timeSeconds;
  if (parsed.isShorts && seconds === null) {
    return `https://www.youtube.com/shorts/${parsed.videoId}`;
  }
  const timeSuffix = seconds !== null && seconds > 0 ? `&t=${seconds}s` : "";
  return `https://${parsed.host}/watch?v=${parsed.videoId}${timeSuffix}`;
}

export function isGoogleAuthUrl(rawUrl: string): boolean {
  const parsed = safeParseHttpUrl(rawUrl);
  if (!parsed) return false;
  return (
    GOOGLE_AUTH_HOSTS.has(parsed.hostname) ||
    parsed.hostname === "consent.youtube.com" ||
    /^(?:accounts|consent)\.google\.(?:(?:co|com)\.)?[a-z]{2,3}$/.test(parsed.hostname)
  );
}

function isYoutubeAuthRedirectUrl(rawUrl: string): boolean {
  const parsed = safeParseHttpUrl(rawUrl);
  if (parsed === null) return false;
  const hostname = parsed.hostname.toLowerCase();
  return YOUTUBE_HOSTS.has(hostname) && /^\/(?:signin|accounts)(?:\/|$)/i.test(parsed.pathname);
}

export function resolveExternalPreviewUrl(input: {
  readonly currentUrl: string;
  readonly isServerTab: boolean;
  readonly environmentId: EnvironmentId;
  readonly fallback: YoutubeTabFallbackEntry | undefined;
  readonly resolveServerUrl: (environmentId: EnvironmentId, url: string) => string;
}): string | null {
  if (!input.currentUrl) return null;
  if (isGoogleAuthUrl(input.currentUrl) || isYoutubeAuthRedirectUrl(input.currentUrl)) {
    return input.fallback?.lastPublicYoutubeUrl ?? null;
  }
  const blocked = input.fallback?.blocked;
  if (
    blocked?.kind === "playback-blocked" &&
    blocked.videoId === parseYoutubeVideoReference(input.currentUrl)?.videoId
  ) {
    return sanitizePublicYoutubeUrl(input.currentUrl, input.fallback?.currentTimeSeconds);
  }
  return input.isServerTab
    ? input.currentUrl
    : input.resolveServerUrl(input.environmentId, input.currentUrl);
}

export function usePreviewExternalUrl(input: {
  readonly runtimeTabId: string | null;
  readonly currentUrl: string;
  readonly isServerTab: boolean;
  readonly environmentId: EnvironmentId;
  readonly resolveServerUrl: (environmentId: EnvironmentId, url: string) => string;
}): string | null {
  const fallback = useYoutubeFallbackStore((state) =>
    input.runtimeTabId ? state.byTabId[input.runtimeTabId] : undefined,
  );
  return resolveExternalPreviewUrl({
    currentUrl: input.currentUrl,
    isServerTab: input.isServerTab,
    environmentId: input.environmentId,
    fallback,
    resolveServerUrl: input.resolveServerUrl,
  });
}

export function isBlockedNoticeVisibleForUrl(
  entry: YoutubeTabFallbackEntry | undefined,
  currentUrl: string,
): YoutubeFallbackBlockedState | null {
  const blocked = entry?.blocked;
  if (!blocked || blocked.dismissed) return null;
  if (blocked.kind === "playback-blocked") {
    const parsed = parseYoutubeVideoReference(currentUrl);
    if (parsed === null) return null;
    if (blocked.videoId !== null && parsed.videoId !== blocked.videoId) return null;
    return blocked;
  }
  return isGoogleAuthUrl(currentUrl) ? blocked : null;
}

function parseGuestNotice(raw: unknown): YoutubeGuestNotice | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.kind === "clear") return { kind: "clear" };
  if (value.kind === "google-login-blocked") return { kind: "google-login-blocked" };
  if (value.kind === "youtube-playback-blocked") {
    if (typeof value.videoId !== "string" || !VIDEO_ID_PATTERN.test(value.videoId)) return null;
    const time =
      typeof value.currentTimeSeconds === "number" &&
      Number.isFinite(value.currentTimeSeconds) &&
      value.currentTimeSeconds > 0
        ? Math.floor(value.currentTimeSeconds)
        : null;
    return { kind: "youtube-playback-blocked", videoId: value.videoId, currentTimeSeconds: time };
  }
  return null;
}

function omitTab(
  byTabId: Readonly<Record<string, YoutubeTabFallbackEntry>>,
  runtimeTabId: string,
): Readonly<Record<string, YoutubeTabFallbackEntry>> {
  if (!(runtimeTabId in byTabId)) return byTabId;
  const copy = { ...byTabId };
  delete copy[runtimeTabId];
  return copy;
}

export const useYoutubeFallbackStore = create<YoutubeFallbackStoreState>()((set) => ({
  byTabId: {},
  syncNavigationUrl: (runtimeTabId, pageUrl) =>
    set((state) => {
      const prev = state.byTabId[runtimeTabId];
      const videoRef = parseYoutubeVideoReference(pageUrl);
      if (videoRef !== null) {
        const keepBlocked =
          prev?.blocked?.kind === "playback-blocked" && prev.blocked.videoId === videoRef.videoId
            ? prev.blocked
            : null;
        return {
          byTabId: {
            ...state.byTabId,
            [runtimeTabId]: {
              lastPublicYoutubeUrl: sanitizePublicYoutubeUrl(
                pageUrl,
                keepBlocked ? prev?.currentTimeSeconds : null,
              ),
              currentTimeSeconds: keepBlocked !== null ? (prev?.currentTimeSeconds ?? null) : null,
              blocked: keepBlocked,
            },
          },
        };
      }
      if (isGoogleAuthUrl(pageUrl) || isYoutubeAuthRedirectUrl(pageUrl)) {
        if (!prev?.lastPublicYoutubeUrl && !prev?.blocked) return state;
        const keepBlocked = prev.blocked?.kind === "login-blocked" ? prev.blocked : null;
        return {
          byTabId: {
            ...state.byTabId,
            [runtimeTabId]: {
              lastPublicYoutubeUrl: prev.lastPublicYoutubeUrl,
              currentTimeSeconds: null,
              blocked: keepBlocked,
            },
          },
        };
      }
      const nextByTabId = omitTab(state.byTabId, runtimeTabId);
      return nextByTabId === state.byTabId ? state : { byTabId: nextByTabId };
    }),
  applyGuestNotice: (runtimeTabId, pageUrl, notice) =>
    set((state) => {
      const prev = state.byTabId[runtimeTabId];
      if (notice.kind === "clear") {
        if (!prev?.blocked) return state;
        const videoRef = parseYoutubeVideoReference(pageUrl);
        if (videoRef === null && !isGoogleAuthUrl(pageUrl) && !isYoutubeAuthRedirectUrl(pageUrl)) {
          return { byTabId: omitTab(state.byTabId, runtimeTabId) };
        }
        return {
          byTabId: {
            ...state.byTabId,
            [runtimeTabId]: {
              ...prev,
              currentTimeSeconds: null,
              blocked: null,
            },
          },
        };
      }

      if (notice.kind === "youtube-playback-blocked") {
        const videoRef = parseYoutubeVideoReference(pageUrl);
        if (videoRef === null || notice.videoId !== videoRef.videoId) return state;
        const cleanUrl = sanitizePublicYoutubeUrl(pageUrl, notice.currentTimeSeconds);
        const alreadyDismissedSameVideo =
          prev?.blocked?.kind === "playback-blocked" &&
          prev.blocked.videoId === videoRef.videoId &&
          prev.blocked.dismissed;
        return {
          byTabId: {
            ...state.byTabId,
            [runtimeTabId]: {
              lastPublicYoutubeUrl: cleanUrl,
              currentTimeSeconds: notice.currentTimeSeconds,
              blocked: {
                kind: "playback-blocked",
                videoId: videoRef.videoId,
                dismissed: alreadyDismissedSameVideo,
              },
            },
          },
        };
      }

      if (!isGoogleAuthUrl(pageUrl)) return state;
      const alreadyDismissed =
        prev?.blocked?.kind === "login-blocked" && prev.blocked.dismissed === true;
      return {
        byTabId: {
          ...state.byTabId,
          [runtimeTabId]: {
            lastPublicYoutubeUrl: prev?.lastPublicYoutubeUrl ?? null,
            currentTimeSeconds: null,
            blocked: {
              kind: "login-blocked",
              videoId: null,
              dismissed: alreadyDismissed,
            },
          },
        },
      };
    }),
  dismissBlocked: (runtimeTabId) =>
    set((state) => {
      const prev = state.byTabId[runtimeTabId];
      if (!prev?.blocked || prev.blocked.dismissed) return state;
      return {
        byTabId: {
          ...state.byTabId,
          [runtimeTabId]: {
            ...prev,
            blocked: { ...prev.blocked, dismissed: true },
          },
        },
      };
    }),
  clearTab: (runtimeTabId) =>
    set((state) => {
      const nextByTabId = omitTab(state.byTabId, runtimeTabId);
      return nextByTabId === state.byTabId ? state : { byTabId: nextByTabId };
    }),
}));

interface YoutubeObservedWebview extends HTMLElement {
  getURL(): string;
}

export function attachYoutubeFallback(element: HTMLElement, runtimeTabId: string): () => void {
  const webview = element as YoutubeObservedWebview;
  const syncUrl = () => {
    try {
      useYoutubeFallbackStore.getState().syncNavigationUrl(runtimeTabId, webview.getURL());
    } catch {
      // Guest is not attached yet.
    }
  };
  const onMessage = (event: Event) => {
    const { channel, args } = event as Event & { channel?: string; args?: ReadonlyArray<unknown> };
    if (channel !== YOUTUBE_NOTICE_HOST_CHANNEL) return;
    const notice = parseGuestNotice(args?.[0]);
    if (notice === null) return;
    try {
      const pageUrl = webview.getURL();
      const store = useYoutubeFallbackStore.getState();
      store.syncNavigationUrl(runtimeTabId, pageUrl);
      store.applyGuestNotice(runtimeTabId, pageUrl, notice);
    } catch {
      // Guest is not attached yet.
    }
  };
  webview.addEventListener("dom-ready", syncUrl);
  webview.addEventListener("did-navigate", syncUrl);
  webview.addEventListener("did-navigate-in-page", syncUrl);
  webview.addEventListener("ipc-message", onMessage);
  return () => {
    webview.removeEventListener("dom-ready", syncUrl);
    webview.removeEventListener("did-navigate", syncUrl);
    webview.removeEventListener("did-navigate-in-page", syncUrl);
    webview.removeEventListener("ipc-message", onMessage);
    useYoutubeFallbackStore.getState().clearTab(runtimeTabId);
  };
}
