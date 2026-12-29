import { useGT } from "gt-react";
import { ExternalLink, ShieldAlert, X } from "lucide-react";

import { Button } from "~/components/ui/button";

import {
  isBlockedNoticeVisibleForUrl,
  usePreviewExternalUrl,
  useYoutubeFallbackStore,
} from "./youtubeFallback.cn";

export { usePreviewExternalUrl };

interface YoutubeFallbackBannerProps {
  readonly runtimeTabId: string | null;
  readonly url: string;
  readonly openUrl: string | null;
  readonly onOpenInBrowser: () => void;
}

export function YoutubeFallbackBanner({
  runtimeTabId,
  url,
  openUrl,
  onOpenInBrowser,
}: YoutubeFallbackBannerProps) {
  const gt = useGT();
  const entry = useYoutubeFallbackStore((state) =>
    runtimeTabId ? state.byTabId[runtimeTabId] : undefined,
  );
  const dismissBlocked = useYoutubeFallbackStore((state) => state.dismissBlocked);

  const blocked = isBlockedNoticeVisibleForUrl(entry, url);
  if (!runtimeTabId || blocked === null) return null;

  const canOpenPublicVideo = openUrl !== null;
  const message =
    blocked.kind === "playback-blocked"
      ? gt`YouTube requires sign-in. Open the video in your browser to continue.`
      : canOpenPublicVideo
        ? gt`Google blocked embedded sign-in. Open the original video in your browser.`
        : gt`Google blocked embedded sign-in. Sign in through your browser.`;

  const actionLabel =
    blocked.kind === "playback-blocked"
      ? gt({ context: "open in the system browser" })`Open in browser`
      : gt`Open video in browser`;

  return (
    <div
      role="status"
      aria-live="polite"
      data-youtube-fallback-banner={blocked.kind}
      className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-1.5 text-xs text-foreground"
    >
      <ShieldAlert className="size-3.5 shrink-0 text-warning" aria-hidden />
      <p className="min-w-0 flex-1 leading-snug text-muted-foreground">{message}</p>
      {canOpenPublicVideo ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={onOpenInBrowser}
          className="shrink-0"
        >
          <ExternalLink className="size-3" />
          {actionLabel}
        </Button>
      ) : null}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        onClick={() => dismissBlocked(runtimeTabId)}
        aria-label={gt`Dismiss notice`}
        className="shrink-0"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}
