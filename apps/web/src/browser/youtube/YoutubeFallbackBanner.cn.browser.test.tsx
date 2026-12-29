import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { PreviewChromeRow } from "~/components/preview/PreviewChromeRow";
import { render } from "../../../test/render";
import { YoutubeFallbackBanner } from "./YoutubeFallbackBanner.cn";
import { usePreviewExternalUrl, useYoutubeFallbackStore } from "./youtubeFallback.cn";

const TEST_ENV_ID = EnvironmentId.make("environment-1");
const TEST_TAB_ID = "env:thread-1:tab-1";

function TestPreviewShell({
  url,
  onOpenExternal,
}: {
  readonly url: string;
  readonly onOpenExternal: (externalUrl: string) => void;
}) {
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const externalPreviewUrl = usePreviewExternalUrl({
    runtimeTabId: TEST_TAB_ID,
    currentUrl: url,
    isServerTab: false,
    environmentId: TEST_ENV_ID,
    resolveServerUrl: (_env, target) => target,
  });
  const handleOpenInBrowser = () => {
    if (externalPreviewUrl) onOpenExternal(externalPreviewUrl);
  };

  return (
    <div className="flex flex-col bg-background">
      <PreviewChromeRow
        url={url}
        loading={false}
        canGoBack
        canGoForward={false}
        refreshDisabled={false}
        urlInputRef={urlInputRef}
        onBack={() => {}}
        onForward={() => {}}
        onRefresh={() => {}}
        onStopLoading={() => {}}
        onSubmit={() => {}}
        onOpenInBrowser={!url || externalPreviewUrl !== null ? handleOpenInBrowser : undefined}
      />
      <YoutubeFallbackBanner
        runtimeTabId={TEST_TAB_ID}
        url={url}
        openUrl={externalPreviewUrl}
        onOpenInBrowser={handleOpenInBrowser}
      />
    </div>
  );
}

describe("YoutubeFallbackBanner", () => {
  it("shows accurate Chinese notice on blocked playback, reuses external open with clean video URL, and does not auto-jump", async () => {
    useYoutubeFallbackStore.setState({ byTabId: {} });
    using _reset = { [Symbol.dispose]: () => useYoutubeFallbackStore.setState({ byTabId: {} }) };

    const watchUrl = "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s&si=PRIVATE_PARAM";
    const store = useYoutubeFallbackStore.getState();
    store.syncNavigationUrl(TEST_TAB_ID, watchUrl);
    store.applyGuestNotice(TEST_TAB_ID, watchUrl, {
      kind: "youtube-playback-blocked",
      videoId: "4muxFVZ4XfM",
      currentTimeSeconds: null,
    });

    const openExternal = vi.fn();
    await using screen = await render(
      <TestPreviewShell url={watchUrl} onOpenExternal={openExternal} />,
    );

    expect(openExternal).not.toHaveBeenCalled();
    await expect.element(screen.getByText(/YouTube requires sign-in/)).toBeVisible();

    const openBtn = screen.getByRole("button", { name: "Open in browser" });
    await expect.element(openBtn).toBeVisible();
    await userEvent.click(openBtn);

    expect(openExternal).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenCalledWith("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");

    // Dismissing hides the notice while staying on the T3 page.
    await userEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    await expect.element(screen.getByText(/YouTube requires sign-in/)).not.toBeInTheDocument();
  });

  it("uses remembered public YouTube URL on Google login block and never sends Google auth links", async () => {
    useYoutubeFallbackStore.setState({ byTabId: {} });
    using _reset = { [Symbol.dispose]: () => useYoutubeFallbackStore.setState({ byTabId: {} }) };

    const store = useYoutubeFallbackStore.getState();
    store.syncNavigationUrl(TEST_TAB_ID, "https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");
    const googleAuthUrl =
      "https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D4muxFVZ4XfM&dsh=SECRET_TOKEN";
    store.syncNavigationUrl(TEST_TAB_ID, googleAuthUrl);
    store.applyGuestNotice(TEST_TAB_ID, googleAuthUrl, { kind: "google-login-blocked" });

    const openExternal = vi.fn();
    await using screen = await render(
      <TestPreviewShell url={googleAuthUrl} onOpenExternal={openExternal} />,
    );

    await expect.element(screen.getByText(/Google blocked embedded sign-in/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Open video in browser" }));

    expect(openExternal).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenCalledWith("https://www.youtube.com/watch?v=4muxFVZ4XfM&t=403s");
  });

  it("counter-example: hides external-open on Google login block when no public YouTube video precedes it", async () => {
    useYoutubeFallbackStore.setState({ byTabId: {} });
    using _reset = { [Symbol.dispose]: () => useYoutubeFallbackStore.setState({ byTabId: {} }) };

    const googleAuthUrl = "https://accounts.google.com/v3/signin/rejected?dsh=SECRET_TOKEN";
    const store = useYoutubeFallbackStore.getState();
    store.syncNavigationUrl(TEST_TAB_ID, googleAuthUrl);
    store.applyGuestNotice(TEST_TAB_ID, googleAuthUrl, { kind: "google-login-blocked" });

    const openExternal = vi.fn();
    await using screen = await render(
      <TestPreviewShell url={googleAuthUrl} onOpenExternal={openExternal} />,
    );

    await expect
      .element(screen.getByText(/Google blocked embedded sign-in. Sign in through your browser/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /Open in browser/ }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Open in system browser" }))
      .not.toBeInTheDocument();
  });

  it("counter-example: stays hidden during normal YouTube browsing", async () => {
    useYoutubeFallbackStore.setState({ byTabId: {} });
    using _reset = { [Symbol.dispose]: () => useYoutubeFallbackStore.setState({ byTabId: {} }) };

    const openExternal = vi.fn();
    await using screen = await render(
      <TestPreviewShell url="https://www.youtube.com/" onOpenExternal={openExternal} />,
    );

    await expect
      .element(screen.getByRole("button", { name: /Open in browser/ }))
      .not.toBeInTheDocument();
  });
});
