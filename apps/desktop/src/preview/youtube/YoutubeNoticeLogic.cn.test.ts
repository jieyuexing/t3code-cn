import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  YOUTUBE_NOTICE_HOST_CHANNEL,
  inspectYoutubePageState,
  installYoutubeNoticeObserver,
  type YoutubeNoticePayload,
} from "./YoutubeNoticeLogic.cn.ts";

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

function setPlayerMarkup(html: string) {
  document.body.innerHTML = html;
}

describe("YoutubeNoticeLogic", () => {
  it("detects YouTube bot-check playback failure with readyState=0", () => {
    setPlayerMarkup(`
      <ytd-watch-flexy>
        <div id="movie_player">
          <video class="html5-main-video"></video>
          <div id="error-screen">
            <yt-player-error-message-renderer>
              <div id="reason">Sign in to confirm you’re not a bot</div>
              <div id="subreason">This helps protect our community.</div>
            </yt-player-error-message-renderer>
          </div>
        </div>
      </ytd-watch-flexy>
    `);

    expect(
      inspectYoutubePageState(document, "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s"),
    ).toEqual({
      kind: "youtube-playback-blocked",
      videoId: "4muxFVZ4XfM",
      currentTimeSeconds: null,
    });
  });

  it("detects localized Chinese YouTube bot-check message and captures video currentTime", () => {
    setPlayerMarkup(`
      <div id="movie_player">
        <video class="html5-main-video"></video>
        <div class="ytp-error">
          <div class="ytp-error-content-wrap-reason">请登录以确认您不是机器人</div>
        </div>
      </div>
    `);
    const video = document.querySelector("video")!;
    Object.defineProperty(video, "readyState", { value: 0, configurable: true });
    Object.defineProperty(video, "currentTime", { value: 128.7, configurable: true });

    expect(
      inspectYoutubePageState(document, "https://www.youtube.com/watch?v=4muxFVZ4XfM"),
    ).toEqual({
      kind: "youtube-playback-blocked",
      videoId: "4muxFVZ4XfM",
      currentTimeSeconds: 128,
    });
  });

  it("detects Google embedded-browser login block without emitting auth URLs", () => {
    setPlayerMarkup(`
      <main>
        <h1>Couldn’t sign you in</h1>
        <p>This browser or app may not be secure. Try using a different browser.</p>
      </main>
    `);

    expect(
      inspectYoutubePageState(
        document,
        "https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D4muxFVZ4XfM&dsh=SECRET",
      ),
    ).toEqual({ kind: "google-login-blocked" });
  });

  it("detects Chinese Google embedded-browser login block", () => {
    setPlayerMarkup(`
      <div id="view_container">
        <h1>无法登录</h1>
        <p>此浏览器或应用可能不安全。请改用其他浏览器。</p>
      </div>
    `);

    expect(inspectYoutubePageState(document, "https://accounts.google.com/v3/signin")).toEqual({
      kind: "google-login-blocked",
    });
  });

  it("counter-example: ignores matching text in video title, description, or comments", () => {
    setPlayerMarkup(`
      <ytd-watch-flexy>
        <div id="movie_player">
          <video class="html5-main-video"></video>
        </div>
        <h1>How to fix Sign in to confirm you're not a bot</h1>
        <div id="comments">Sign in to confirm you're not a bot happens on VPNs</div>
      </ytd-watch-flexy>
    `);

    expect(
      inspectYoutubePageState(document, "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s"),
    ).toEqual({ kind: "clear" });
  });

  it("counter-example: ignores hidden or stale SPA error screens", () => {
    setPlayerMarkup(`
      <ytd-watch-flexy hidden>
        <div id="error-screen">
          <yt-player-error-message-renderer>Sign in to confirm you’re not a bot</yt-player-error-message-renderer>
        </div>
      </ytd-watch-flexy>
    `);

    expect(
      inspectYoutubePageState(document, "https://www.youtube.com/watch?v=4muxFVZ4XfM"),
    ).toEqual({ kind: "clear" });

    setPlayerMarkup(`
      <div id="error-screen" style="display: none">
        <yt-player-error-message-renderer>Sign in to confirm you’re not a bot</yt-player-error-message-renderer>
      </div>
    `);

    expect(
      inspectYoutubePageState(document, "https://www.youtube.com/watch?v=4muxFVZ4XfM"),
    ).toEqual({ kind: "clear" });
  });

  it("counter-example: clears when the video is actively playing", () => {
    setPlayerMarkup(`
      <div id="movie_player">
        <video class="html5-main-video"></video>
        <yt-player-error-message-renderer>Sign in to confirm you're not a bot</yt-player-error-message-renderer>
      </div>
    `);
    const video = document.querySelector("video")!;
    Object.defineProperty(video, "readyState", { value: 4, configurable: true });
    Object.defineProperty(video, "paused", { value: false, configurable: true });
    Object.defineProperty(video, "ended", { value: false, configurable: true });

    expect(
      inspectYoutubePageState(document, "https://www.youtube.com/watch?v=4muxFVZ4XfM"),
    ).toEqual({ kind: "clear" });
  });

  it("counter-example: ignores ordinary YouTube browse pages, normal Google login form, and spoofed hosts", () => {
    setPlayerMarkup(`
      <yt-player-error-message-renderer>Sign in to confirm you're not a bot</yt-player-error-message-renderer>
      <main>Sign in with your Google Account</main>
    `);

    expect(inspectYoutubePageState(document, "https://www.youtube.com/")).toEqual({
      kind: "clear",
    });
    expect(
      inspectYoutubePageState(document, "https://www.youtube.com/results?search_query=music"),
    ).toEqual({ kind: "clear" });
    expect(
      inspectYoutubePageState(document, "https://accounts.google.com/v3/signin/identifier"),
    ).toEqual({ kind: "clear" });
    expect(
      inspectYoutubePageState(
        document,
        "https://youtube.com.evil.example/watch?v=4muxFVZ4XfM&t=403s",
      ),
    ).toEqual({ kind: "clear" });
  });

  it("observes SPA transitions and skips subframes and non-YouTube hosts", async () => {
    vi.useFakeTimers();
    const sent: Array<{ readonly channel: string; readonly payload: YoutubeNoticePayload }> = [];
    const sendToHost = (channel: string, payload: YoutubeNoticePayload) =>
      sent.push({ channel, payload });

    // Non-YouTube host: no messages sent.
    const noopCleanup = installYoutubeNoticeObserver(sendToHost, window, document);
    expect(sent).toEqual([]);
    noopCleanup();

    // Subframe on YouTube: no messages sent.
    const subframeWin = {
      get top() {
        return window;
      },
      location: { href: "https://www.youtube.com/watch?v=4muxFVZ4XfM" },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Window;
    const subframeCleanup = installYoutubeNoticeObserver(sendToHost, subframeWin, document);
    expect(sent).toEqual([]);
    subframeCleanup();

    // Top-level YouTube window transitioning from normal to blocked and back to home.
    const listeners = new Map<string, Set<EventListener>>();
    const ytWin = {
      location: { href: "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s" },
      addEventListener: (name: string, fn: EventListener) => {
        const set = listeners.get(name) ?? new Set();
        set.add(fn);
        listeners.set(name, set);
      },
      removeEventListener: (name: string, fn: EventListener) => {
        listeners.get(name)?.delete(fn);
      },
    } as unknown as Window;
    (ytWin as { top: Window }).top = ytWin;

    const cleanup = installYoutubeNoticeObserver(sendToHost, ytWin, document);
    expect(sent).toEqual([{ channel: YOUTUBE_NOTICE_HOST_CHANNEL, payload: { kind: "clear" } }]);

    setPlayerMarkup(`
      <div id="movie_player">
        <yt-player-error-message-renderer>Sign in to confirm you're not a bot</yt-player-error-message-renderer>
      </div>
    `);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.at(-1)).toEqual({
      channel: YOUTUBE_NOTICE_HOST_CHANNEL,
      payload: {
        kind: "youtube-playback-blocked",
        videoId: "4muxFVZ4XfM",
        currentTimeSeconds: null,
      },
    });

    ytWin.location.href = "https://www.youtube.com/watch?v=BBBBBBBBBBB";
    for (const fn of listeners.get("yt-navigate-finish") ?? []) fn(new Event("yt-navigate-finish"));
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.at(-1)?.payload).toEqual({
      kind: "youtube-playback-blocked",
      videoId: "BBBBBBBBBBB",
      currentTimeSeconds: null,
    });

    (ytWin as { location: { href: string } }).location.href = "https://www.youtube.com/";
    for (const fn of listeners.get("yt-navigate-finish") ?? []) fn(new Event("yt-navigate-finish"));
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.at(-1)).toEqual({
      channel: YOUTUBE_NOTICE_HOST_CHANNEL,
      payload: { kind: "clear" },
    });

    cleanup();
  });
});
