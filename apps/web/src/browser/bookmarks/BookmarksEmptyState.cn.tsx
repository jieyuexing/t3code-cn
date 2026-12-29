import { useGT, T } from "gt-react";
import { parseUrl } from "@t3tools/shared/url";
import { Bookmark, Pencil, Pin, PinOff, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState, type ComponentProps } from "react";

import { useBrowserDefaults } from "~/browser/browserDefaults";
import { BookmarkProfileTag } from "~/browser/profiles/BookmarkProfileTag.cn";
import { PreviewEmptyState as UpstreamPreviewEmptyState } from "~/components/preview/PreviewEmptyState";
import { useDiscoveredLocalServers } from "~/components/preview/useDiscoveredLocalServers";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { openBrowserTab } from "~/browser/browserTab";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { BookmarkDialog } from "./BookmarkDialog.cn";
import { bookmarkDisplayHost, bookmarkProfileId, type BrowserBookmark } from "./bookmarkLogic.cn";
import { BookmarkSiteIcon } from "./BookmarkSiteIcon.cn";
import { useBrowserBookmarksStore } from "./bookmarksStore.cn";

type UpstreamEmptyStateProps = ComponentProps<typeof UpstreamPreviewEmptyState> & {
  /** The blank tab's account; a bookmark for another account opens in a tab of its own. */
  readonly profileId?: string | undefined;
};

export function PreviewEmptyState(props: UpstreamEmptyStateProps) {
  const gt = useGT();
  const { threadRef, environmentId, configuredUrls, recentEntries, onOpenUrl } = props;
  const items = useBrowserBookmarksStore((state) => state.items);
  const loaded = useBrowserBookmarksStore((state) => state.loaded);
  const loading = useBrowserBookmarksStore((state) => state.loading);
  const saving = useBrowserBookmarksStore((state) => state.saving);
  const degraded = useBrowserBookmarksStore((state) => state.degraded);
  const error = useBrowserBookmarksStore((state) => state.error);
  const ensureLoaded = useBrowserBookmarksStore((state) => state.ensureLoaded);
  const reload = useBrowserBookmarksStore((state) => state.reload);
  const addBookmark = useBrowserBookmarksStore((state) => state.addBookmark);
  const updateBookmark = useBrowserBookmarksStore((state) => state.updateBookmark);
  const removeBookmark = useBrowserBookmarksStore((state) => state.removeBookmark);
  const togglePinBookmark = useBrowserBookmarksStore((state) => state.togglePinBookmark);

  const defaults = useBrowserDefaults();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const [dialog, setDialog] = useState<
    { readonly mode: "add" } | { readonly mode: "edit"; readonly bookmark: BrowserBookmark } | null
  >(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads shared browser bookmarks from the server when the jump page mounts or environment changes
  useEffect(() => {
    void ensureLoaded(environmentId);
  }, [ensureLoaded, environmentId]);

  const servers = useDiscoveredLocalServers({
    environmentId,
    configuredUrls,
  });
  const recents = recentEntries.filter((entry) => parseUrl(entry.url) !== null);
  const hasUpstreamContent = servers.length > 0 || recents.length > 0;

  const openBookmark = (bookmark: BrowserBookmark) => {
    const profileId = bookmarkProfileId(bookmark, defaults.profileId);
    if (profileId !== (props.profileId ?? defaults.profileId)) {
      void openBrowserTab({
        threadRef,
        url: bookmark.url,
        profileId,
        background: false,
        openPreview,
      }).catch((cause: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Could not open ${{ title: bookmark.title }}`,
          description: cause instanceof Error ? cause.message : undefined,
        });
      });
      return;
    }
    onOpenUrl(bookmark.url);
  };

  return (
    <div className="scrollbar-gutter-both flex h-full min-h-0 overflow-y-auto px-5 py-8">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <section className="flex flex-col gap-3" aria-label={gt`Bookmarks`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Bookmark className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Bookmarks</T>
              </h2>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setDialog({ mode: "add" })}
            >
              <Plus />
              <T>Add bookmark</T>
            </Button>
          </div>

          {degraded ? (
            <p className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs text-muted-foreground">
              <T>
                The bookmark file is invalid. Default bookmarks are shown. Saving will overwrite the
                file.
              </T>
            </p>
          ) : null}

          {error && !loaded ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-background px-3 py-2.5 text-xs text-muted-foreground">
              <span className="min-w-0 truncate">{error}</span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={loading}
                onClick={() => void reload(environmentId)}
              >
                <RefreshCw className={cn(loading && "animate-spin")} />
                <T>Retry</T>
              </Button>
            </div>
          ) : items.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {items.map((bookmark) => {
                const pinned = bookmark.pinToSidebar === true;
                const hostLabel = bookmarkDisplayHost(bookmark);
                return (
                  <div
                    key={bookmark.id}
                    className="group relative flex items-center rounded-xl border border-border/70 bg-background transition-colors hover:border-border hover:bg-accent/30"
                  >
                    <button
                      type="button"
                      onClick={() => openBookmark(bookmark)}
                      className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 pr-20 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring rounded-xl"
                    >
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-foreground">
                        <BookmarkSiteIcon bookmark={bookmark} className="size-4" />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {bookmark.title}
                          </span>
                          <BookmarkProfileTag profileId={bookmark.profileId} />
                          {pinned ? (
                            <Pin
                              aria-label={gt`Pinned to sidebar`}
                              className="size-3 shrink-0 text-primary"
                            />
                          ) : null}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">{hostLabel}</span>
                      </span>
                    </button>

                    <div className="absolute right-2 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                      <SharedTooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={
                              pinned
                                ? gt`Unpin ${{ title: bookmark.title }}`
                                : gt`Pin ${{ title: bookmark.title }} to sidebar`
                            }
                            onClick={() => void togglePinBookmark(bookmark.id, environmentId)}
                          />
                        }
                        label={pinned ? gt`Unpin from sidebar` : gt`Pin to sidebar`}
                      >
                        {pinned ? <PinOff /> : <Pin />}
                      </SharedTooltipTrigger>
                      <SharedTooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt`Edit ${{ title: bookmark.title }}`}
                            onClick={() => setDialog({ mode: "edit", bookmark })}
                          />
                        }
                        label={gt({ context: "verb, edit a bookmark" })`Edit`}
                      >
                        <Pencil />
                      </SharedTooltipTrigger>
                      <SharedTooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-destructive"
                            aria-label={gt`Delete ${{ title: bookmark.title }}`}
                            onClick={() => void removeBookmark(bookmark.id, environmentId)}
                          />
                        }
                        label={gt({ context: "verb, delete a bookmark" })`Delete`}
                      >
                        <Trash2 />
                      </SharedTooltipTrigger>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : loaded ? (
            <div className="rounded-xl border border-dashed border-border/70 px-4 py-6 text-center text-xs text-muted-foreground">
              <T>No bookmarks yet. Click “Add bookmark” or use the star in the address bar.</T>
            </div>
          ) : null}
        </section>

        {hasUpstreamContent ? (
          <div className="[&>div]:h-auto [&>div]:overflow-visible [&>div]:px-0 [&>div]:py-0">
            <UpstreamPreviewEmptyState {...props} />
          </div>
        ) : null}
      </div>

      {dialog ? (
        <BookmarkDialog
          bookmark={dialog.mode === "edit" ? dialog.bookmark : null}
          busy={saving}
          onClose={() => setDialog(null)}
          onSubmit={(value) =>
            dialog.mode === "edit"
              ? updateBookmark(dialog.bookmark.id, value, environmentId)
              : addBookmark(value, environmentId)
          }
        />
      ) : null}
    </div>
  );
}
