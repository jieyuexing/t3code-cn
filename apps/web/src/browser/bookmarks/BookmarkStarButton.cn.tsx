import { useGT } from "gt-react";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { Star } from "lucide-react";
import { useEffect } from "react";

import { useBrowserDefaults } from "~/browser/browserDefaults";
import { useCompanionPage } from "~/browser/companion/useCompanionPage.cn";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useThreadPreviewState } from "~/previewStateStore";

import { findBookmarkForUrl, normalizeBookmarkUrl } from "./bookmarkLogic.cn";
import { useBrowserBookmarksStore } from "./bookmarksStore.cn";

export function BookmarkStarButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
  const gt = useGT();
  const page = useCompanionPage(props.threadRef, props.tabId);
  const items = useBrowserBookmarksStore((state) => state.items);
  const ensureLoaded = useBrowserBookmarksStore((state) => state.ensureLoaded);
  const toggleUrlBookmark = useBrowserBookmarksStore((state) => state.toggleUrlBookmark);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches shared browser bookmarks once for the toolbar star state
  useEffect(() => {
    void ensureLoaded(props.threadRef.environmentId);
  }, [ensureLoaded, props.threadRef.environmentId]);

  const defaultProfileId = useBrowserDefaults().profileId;
  const tabProfileId = useThreadPreviewState(props.threadRef).sessions[page.tabId ?? ""]?.profileId;
  const profile = { profileId: tabProfileId ?? DEFAULT_BROWSER_PROFILE_ID, defaultProfileId };
  const normalizedUrl = normalizeBookmarkUrl(page.url);
  const existing =
    normalizedUrl === null ? null : findBookmarkForUrl(items, normalizedUrl, profile);
  const bookmarked = existing !== null;
  const label =
    normalizedUrl === null
      ? gt`Open a page to bookmark it`
      : bookmarked
        ? gt`Remove bookmark`
        : gt`Bookmark this page`;

  const handleToggle = () => {
    if (normalizedUrl === null) return;
    void toggleUrlBookmark({
      url: normalizedUrl,
      title: page.title,
      preferredEnvironmentId: props.threadRef.environmentId,
      profile,
    }).then((result) => {
      if (!result.ok) return;
      toastManager.add({
        type: "success",
        title: result.bookmarked ? gt`Bookmark added` : gt`Bookmark removed`,
        description: result.title,
      });
    });
  };

  if (normalizedUrl === null) {
    return (
      <SharedTooltipTrigger render={<span className="inline-flex" />} label={label}>
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          disabled
          aria-label={label}
          data-bookmark-star
        >
          <Star />
        </Button>
      </SharedTooltipTrigger>
    );
  }

  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={bookmarked ? "secondary" : "ghost"}
          size="icon-xs"
          type="button"
          aria-label={label}
          aria-pressed={bookmarked}
          data-bookmark-star
          onClick={handleToggle}
        />
      }
      label={label}
    >
      <Star className={cn(bookmarked && "fill-warning text-warning")} />
    </SharedTooltipTrigger>
  );
}
