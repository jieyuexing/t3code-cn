import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  attachYoutubeFallback,
  isBlockedNoticeVisibleForUrl,
  isGoogleAuthUrl,
  parseYoutubeTimeParam,
  resolveExternalPreviewUrl,
  sanitizePublicYoutubeUrl,
  useYoutubeFallbackStore,
} from "./youtubeFallback.cn";

const ENV_ID = EnvironmentId.make("env-test");

beforeEach(() => {
  useYoutubeFallbackStore.setState({ byTabId: {} });
});

describe("youtubeFallback", () => {
  it("parses YouTube timestamp formats and rejects invalid values", () => {
    expect(parseYoutubeTimeParam("403")).toBe(403);
    expect(parseYoutubeTimeParam("403s")).toBe(403);
    expect(parseYoutubeTimeParam("6m43s")).toBe(403);
    expect(parseYoutubeTimeParam("1h2m3s")).toBe(3723);
    expect(parseYoutubeTimeParam("0s")).toBeNull();
    expect(parseYoutubeTimeParam("-10")).toBeNull();
    expect(parseYoutubeTimeParam("abc")).toBeNull();
  });

  it("sanitizes public YouTube video URLs while preserving video ID and time position", () => {
    expect(sanitizePublicYoutubeUrl("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s")).toBe(
      "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s",
    );

    expect(
      sanitizePublicYoutubeUrl(
        "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=6m43s&si=SECRET&pp=PRIVATE&list=WL&ab_channel=Test",
      ),
    ).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");

    expect(sanitizePublicYoutubeUrl("https://youtu.be/4muxFVZ4XfM?t=403&si=SECRET_SHARE")).toBe(
      "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s",
    );

    expect(
      sanitizePublicYoutubeUrl("https://www.youtube.com/embed/4muxFVZ4XfM?start=403&autoplay=1"),
    ).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");

    expect(
      sanitizePublicYoutubeUrl("https://www.youtube.com/live/4muxFVZ4XfM?t=90&feature=share"),
    ).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=90s");

    expect(
      sanitizePublicYoutubeUrl("https://www.youtube.com/shorts/4muxFVZ4XfM?feature=share"),
    ).toBe("https://www.youtube.com/shorts/4muxFVZ4XfM");

    expect(
      sanitizePublicYoutubeUrl("https://music.youtube.com/watch?v=4muxFVZ4XfM&t=65&si=secret"),
    ).toBe("https://music.youtube.com/watch?v=4muxFVZ4XfM&t=65s");

    expect(sanitizePublicYoutubeUrl("https://www.youtube.com/watch?v=4muxFVZ4XfM#t=403s")).toBe(
      "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s",
    );

    // readyState=0 (currentTime=0/null) keeps the URL's t=403s; live playback time overrides it.
    expect(sanitizePublicYoutubeUrl("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s", 0)).toBe(
      "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s",
    );
    expect(
      sanitizePublicYoutubeUrl("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s", 512),
    ).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=512s");
  });

  it("counter-example: rejects Google auth links, non-video pages, invalid IDs, and lookalike hosts", () => {
    expect(
      sanitizePublicYoutubeUrl(
        "https://accounts.google.com/v3/signin?continue=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D4muxFVZ4XfM&dsh=SECRET",
      ),
    ).toBeNull();
    expect(
      sanitizePublicYoutubeUrl("https://youtube.com.evil.example/watch?v=4muxFVZ4XfM"),
    ).toBeNull();
    expect(sanitizePublicYoutubeUrl("https://www.youtube.com/")).toBeNull();
    expect(
      sanitizePublicYoutubeUrl("https://www.youtube.com/results?search_query=4muxFVZ4XfM"),
    ).toBeNull();
    expect(sanitizePublicYoutubeUrl("https://www.youtube.com/watch?v=too-short")).toBeNull();
    expect(sanitizePublicYoutubeUrl("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=-5")).toBe(
      "https://www.youtube.com/watch?v=4muxFVZ4XfM",
    );
  });

  it("never emits Google auth URLs when resolving external preview URL", () => {
    const googleAuthUrl =
      "https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D4muxFVZ4XfM&dsh=SECRET";
    expect(isGoogleAuthUrl(googleAuthUrl)).toBe(true);

    // Without a remembered YouTube video -> null (refuses to open Google auth link).
    expect(
      resolveExternalPreviewUrl({
        currentUrl: googleAuthUrl,
        isServerTab: false,
        environmentId: ENV_ID,
        fallback: undefined,
        resolveServerUrl: (_env, u) => u,
      }),
    ).toBeNull();

    // With a remembered public YouTube video -> opens only the sanitized public YouTube URL.
    expect(
      resolveExternalPreviewUrl({
        currentUrl: googleAuthUrl,
        isServerTab: false,
        environmentId: ENV_ID,
        fallback: {
          lastPublicYoutubeUrl: "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s",
          currentTimeSeconds: null,
          blocked: { kind: "login-blocked", videoId: null, dismissed: false },
        },
        resolveServerUrl: (_env, u) => u,
      }),
    ).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");

    // Non-YouTube pages continue using the normal server URL resolver.
    expect(
      resolveExternalPreviewUrl({
        currentUrl: "http://localhost:3000/app?token=1",
        isServerTab: false,
        environmentId: ENV_ID,
        fallback: undefined,
        resolveServerUrl: (_env, u) => u.replace("localhost", "127.0.0.1"),
      }),
    ).toBe("http://127.0.0.1:3000/app?token=1");
  });

  it("preserves normal playlists and never forwards an authentication redirect", () => {
    const resolve = (currentUrl: string) =>
      resolveExternalPreviewUrl({
        currentUrl,
        isServerTab: false,
        environmentId: ENV_ID,
        fallback: undefined,
        resolveServerUrl: (_env, url) => url,
      });
    const playlist = "https://www.youtube.com/watch?v=4muxFVZ4XfM&list=PLabc&index=3";
    expect(resolve(playlist)).toBe(playlist);
    for (const url of [
      "https://consent.youtube.com/m",
      "https://accounts.google.co.jp/login",
      "https://youtube.com/accounts/ServiceLogin",
    ]) {
      expect(resolve(url)).toBeNull();
    }
  });

  it("tracks YouTube -> Google sign-in -> back -> home transitions and dismissal", () => {
    const store = useYoutubeFallbackStore.getState();
    const watchUrl = "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s&si=SECRET";
    const googleUrl = "https://accounts.google.com/v3/signin/rejected?dsh=SECRET";

    store.syncNavigationUrl("tab-1", watchUrl);
    store.applyGuestNotice("tab-1", watchUrl, {
      kind: "youtube-playback-blocked",
      videoId: "4muxFVZ4XfM",
      currentTimeSeconds: null,
    });

    let entry = useYoutubeFallbackStore.getState().byTabId["tab-1"];
    expect(entry?.lastPublicYoutubeUrl).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");
    expect(isBlockedNoticeVisibleForUrl(entry, watchUrl)?.kind).toBe("playback-blocked");

    // User clicks Sign In -> youtube.com/signin -> accounts.google.com
    store.syncNavigationUrl("tab-1", "https://www.youtube.com/signin?action_handle_signin=true");
    store.syncNavigationUrl("tab-1", googleUrl);
    store.applyGuestNotice("tab-1", googleUrl, { kind: "google-login-blocked" });

    entry = useYoutubeFallbackStore.getState().byTabId["tab-1"];
    expect(entry?.lastPublicYoutubeUrl).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");
    expect(isBlockedNoticeVisibleForUrl(entry, googleUrl)?.kind).toBe("login-blocked");
    // Counter-example: stale notice never matches an unrelated URL before state updates.
    expect(isBlockedNoticeVisibleForUrl(entry, "https://www.youtube.com/")).toBeNull();

    // User dismisses banner on same video -> repeated DOM notice does not re-open it.
    store.syncNavigationUrl("tab-1", watchUrl);
    store.applyGuestNotice("tab-1", watchUrl, {
      kind: "youtube-playback-blocked",
      videoId: "4muxFVZ4XfM",
      currentTimeSeconds: null,
    });
    store.dismissBlocked("tab-1");
    store.applyGuestNotice("tab-1", watchUrl, {
      kind: "youtube-playback-blocked",
      videoId: "4muxFVZ4XfM",
      currentTimeSeconds: null,
    });
    expect(
      isBlockedNoticeVisibleForUrl(useYoutubeFallbackStore.getState().byTabId["tab-1"], watchUrl),
    ).toBeNull();

    // Navigating to YouTube home clears fallback state.
    store.syncNavigationUrl("tab-1", "https://www.youtube.com/");
    expect(useYoutubeFallbackStore.getState().byTabId["tab-1"]).toBeUndefined();
  });

  it("attaches to webview IPC events and cleans up on detach", () => {
    const target = new EventTarget() as EventTarget & {
      addEventListener: EventTarget["addEventListener"];
      removeEventListener: EventTarget["removeEventListener"];
      getURL: () => string;
    };
    let currentUrl = "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s";
    target.getURL = () => currentUrl;

    const detach = attachYoutubeFallback(target as unknown as HTMLElement, "tab-ipc");
    const ipcEvent = new Event("ipc-message") as Event & {
      channel: string;
      args: unknown[];
    };
    ipcEvent.channel = "cn-youtube:notice";
    ipcEvent.args = [
      { kind: "youtube-playback-blocked", videoId: "4muxFVZ4XfM", currentTimeSeconds: 420 },
    ];
    target.dispatchEvent(ipcEvent);

    const entry = useYoutubeFallbackStore.getState().byTabId["tab-ipc"];
    expect(entry?.lastPublicYoutubeUrl).toBe("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=420s");
    expect(entry?.blocked?.kind).toBe("playback-blocked");

    currentUrl = "https://www.youtube.com/watch?v=BBBBBBBBBBB";
    target.dispatchEvent(new Event("did-navigate-in-page"));
    target.dispatchEvent(ipcEvent);
    expect(useYoutubeFallbackStore.getState().byTabId["tab-ipc"]?.blocked).toBeNull();
    detach();
    expect(useYoutubeFallbackStore.getState().byTabId["tab-ipc"]).toBeUndefined();
  });
});
