import { useNavigate } from "@tanstack/react-router";
import { mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileCodeIcon,
  ImageIcon,
  ImagesIcon,
  Maximize2Icon,
  Minimize2Icon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { ZoomableImage, type ZoomableImageHandle } from "~/components/chat/ZoomableImage";
import { HtmlRenderDocument } from "~/components/files/BrowserDocumentFrame";
import { AttachmentImage } from "~/components/media/AttachmentImage";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useClientSettings } from "~/hooks/useSettings";
import { observeIntersection } from "~/lib/observeIntersection";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { readThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { mediaAssetResource } from "./mediaAsset.cn";
import { type MediaItem, useMediaSource } from "./mediaSource.cn";

function MediaThumbnail({ item }: { readonly item: MediaItem }) {
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const [loaded, setLoaded] = useState<string>();
  const state = useAssetUrlState(
    item.threadRef.environmentId,
    visible && item.kind === "image" ? mediaAssetResource(item) : null,
  );
  const src = state._tag === "Success" ? state.url : undefined;
  const Icon = item.kind === "html" ? FileCodeIcon : ImageIcon;

  return (
    <span
      ref={
        visible || item.kind === "html"
          ? undefined
          : (node) => {
              if (node) {
                return observeIntersection(
                  node,
                  (entry) => entry.isIntersecting && setVisible(true),
                );
              }
            }
      }
      className="relative grid h-10 w-12 shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground"
    >
      {(!src || loaded !== src) && <Icon aria-hidden className="size-4" />}
      {src && (
        <AttachmentImage
          key={src}
          className={`absolute inset-0 size-full object-cover ${loaded === src ? "" : "invisible"}`}
          alt=""
          name={item.name}
          decoding="async"
          loading="lazy"
          src={src}
          onLoad={() => setLoaded(src)}
        />
      )}
    </span>
  );
}

function MediaPreview({
  item,
  expanded,
  setExpanded,
  imageIndex,
  imageCount,
  stepImage,
  dismissPreview,
  openSource,
  imageRef,
  imageSurfaceRef,
  previewRef,
  assetRevision,
  failedImageSrc,
  onImageError,
}: {
  readonly item: MediaItem;
  readonly expanded: boolean;
  readonly setExpanded: (expanded: boolean) => void;
  readonly imageIndex: number;
  readonly imageCount: number;
  readonly stepImage: (direction: -1 | 1) => void;
  readonly dismissPreview: () => void;
  readonly openSource: () => void;
  readonly imageRef: RefObject<ZoomableImageHandle | null>;
  readonly imageSurfaceRef: RefObject<HTMLDivElement | null>;
  readonly previewRef: RefObject<HTMLElement | null>;
  readonly assetRevision: string | undefined;
  readonly failedImageSrc: string | null;
  readonly onImageError: (src: string) => void;
}) {
  const gt = useGT();
  const resource = mediaAssetResource(item);
  const asset = useAssetUrlState(item.threadRef.environmentId, resource, assetRevision);
  const src = asset._tag === "Success" ? asset.url : null;
  const image = item.kind === "image";
  const documentRevision =
    asset._tag === "Success" && item.path !== undefined ? (asset.fileRevision ?? asset.url) : null;
  const mimeType =
    item.attachment?.mimeType ??
    mediaMimeTypeFromExtension(item.name.slice(item.name.lastIndexOf("."))) ??
    undefined;
  const canStep = image && imageCount > 1;
  const maximizeLabel = expanded ? gt`Restore preview size` : gt`Maximize preview`;

  const restoreImageFocus = (control: HTMLElement | null | undefined) => {
    const surface = imageSurfaceRef.current;
    if (surface && surface.ownerDocument.activeElement === surface) {
      control?.focus({ preventScroll: true });
    }
  };

  return (
    <section
      ref={previewRef}
      tabIndex={-1}
      aria-label={gt`Selected media preview`}
      className={`flex min-h-0 flex-col bg-background outline-none ${expanded ? "flex-1" : "h-[min(56dvh,32rem)] shrink-0 border-b border-border"}`}
    >
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b border-border/60 px-3">
        <span dir="auto" className="mr-auto min-w-0 truncate text-xs font-medium">
          {item.name}
        </span>
        {canStep && (
          <>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Previous media`}
              onClick={() => stepImage(-1)}
            >
              <ChevronLeftIcon aria-hidden />
            </Button>
            <span
              aria-live="polite"
              className="shrink-0 text-2xs text-muted-foreground tabular-nums"
            >
              {imageIndex + 1}/{imageCount}
            </span>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Next media`}
              onClick={() => stepImage(1)}
            >
              <ChevronRightIcon aria-hidden />
            </Button>
          </>
        )}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Open source thread`}
              onClick={openSource}
            />
          }
          label={gt`Open source thread`}
        >
          <ArrowUpRightIcon aria-hidden />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={maximizeLabel}
              aria-pressed={expanded}
              onClick={() => setExpanded(!expanded)}
            />
          }
          label={maximizeLabel}
        >
          {expanded ? <Minimize2Icon aria-hidden /> : <Maximize2Icon aria-hidden />}
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Close preview`}
              onClick={dismissPreview}
            />
          }
          label={gt`Close preview`}
        >
          <XIcon aria-hidden />
        </SharedTooltipTrigger>
      </div>
      <div
        ref={image ? imageSurfaceRef : undefined}
        tabIndex={image ? -1 : undefined}
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        {resource === null ||
        asset._tag === "Failure" ||
        (src !== null && failedImageSrc === src) ? (
          <p role="status" className="m-auto px-4 text-center text-sm text-muted-foreground">
            {gt`Media preview unavailable.`}
          </p>
        ) : src === null ? (
          <p role="status" className="m-auto px-4 text-center text-sm text-muted-foreground">
            {gt`Loading media preview…`}
          </p>
        ) : !image ? (
          <HtmlRenderDocument
            key={JSON.stringify([item.id, documentRevision])}
            src={src}
            title={item.name}
            threadRef={item.threadRef}
            className="min-h-0 flex-1"
            allowHostActions={false}
            onUnhandledEscape={expanded ? () => setExpanded(false) : dismissPreview}
          />
        ) : expanded ? (
          <div
            ref={(node) =>
              restoreImageFocus(node?.querySelector<HTMLElement>('[role="region"][tabindex="0"]'))
            }
            className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden p-4 [--media-width:calc(100vw-2rem)]"
          >
            <ZoomableImage
              key={item.id}
              ref={imageRef}
              src={src}
              name={item.name}
              mimeType={mimeType}
              onError={() => onImageError(src)}
            />
          </div>
        ) : (
          <button
            ref={restoreImageFocus}
            type="button"
            aria-label={gt`Enlarge ${{ name: item.name }}`}
            className="grid min-h-0 flex-1 cursor-zoom-in place-items-center overflow-hidden p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setExpanded(true);
            }}
          >
            <AttachmentImage
              key={item.id}
              alt={item.name}
              className="min-h-0 max-h-full max-w-full rounded-md object-contain"
              name={item.name}
              mimeType={mimeType}
              src={src}
              onError={() => onImageError(src)}
            />
          </button>
        )}
      </div>
    </section>
  );
}

export default function MediaDrawer({
  expanded,
  setExpanded,
  onClose,
  imageSurfaceRef,
}: {
  readonly expanded: boolean;
  readonly setExpanded: (expanded: boolean) => void;
  readonly onClose: () => void;
  readonly imageSurfaceRef: RefObject<HTMLDivElement | null>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { items, loading, error, refresh } = useMediaSource();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const [previewRetry, setPreviewRetry] = useState<{ id: string; revision: string }>();
  const imageRef = useRef<ZoomableImageHandle>(null);
  const previewRef = useRef<HTMLElement>(null);
  const ordered = items.toSorted(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
  );
  const selected = ordered.find((item) => item.id === selectedId);
  const images = ordered.filter((item) => item.kind === "image");
  const imageIndex = images.findIndex((item) => item.id === selectedId);
  const maximize = expanded && selected !== undefined;
  const keepPreviewFocus = () => {
    const surface = imageSurfaceRef.current;
    if (surface?.contains(surface.ownerDocument.activeElement)) {
      previewRef.current?.focus({ preventScroll: true });
    }
  };
  const selectItem = (id: string | null) => {
    keepPreviewFocus();
    setFailedImageSrc(null);
    setSelectedId(id);
  };
  const dismissPreview = () => {
    selectItem(null);
    setExpanded(false);
  };
  const stepImage = (direction: -1 | 1) => {
    const next = images[(imageIndex + direction + images.length) % images.length];
    if (next) selectItem(next.id);
  };
  const refreshMedia = () => {
    if (selected !== undefined) {
      setFailedImageSrc(null);
      setPreviewRetry({ id: selected.id, revision: String(Date.now()) });
    }
    refresh();
  };
  const openSource = (item: MediaItem) => {
    const ref = resolveThreadOpenRoute(item.threadRef, readThreadShell(item.threadRef), false);
    onClose();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };
  const closeLabel = gt`Close media drawer`;
  const refreshLabel = gt`Refresh media`;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (
          imageIndex < 0 ||
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
        )
          return;
        const panned = imageRef.current?.pan(event.key);
        if (!panned && images.length < 2) return;
        event.preventDefault();
        event.stopPropagation();
        if (!panned) stepImage(event.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      <div className="flex min-h-11 shrink-0 items-center gap-1 border-b border-border px-3">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          <ImagesIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-medium">{gt`Media drawer`}</span>
        </div>
        {(!maximize || selected?.kind === "html") && (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={refreshLabel}
                disabled={loading}
                onClick={refreshMedia}
              />
            }
            label={refreshLabel}
          >
            <RefreshCwIcon aria-hidden />
          </SharedTooltipTrigger>
        )}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={closeLabel}
              onClick={onClose}
            />
          }
          label={closeLabel}
        >
          <XIcon aria-hidden />
        </SharedTooltipTrigger>
      </div>
      {selected !== undefined && (
        <MediaPreview
          item={selected}
          expanded={maximize}
          setExpanded={setExpanded}
          imageIndex={imageIndex}
          imageCount={images.length}
          stepImage={stepImage}
          dismissPreview={dismissPreview}
          openSource={() => openSource(selected)}
          imageRef={imageRef}
          imageSurfaceRef={imageSurfaceRef}
          previewRef={previewRef}
          assetRevision={previewRetry?.id === selected.id ? previewRetry.revision : undefined}
          failedImageSrc={failedImageSrc}
          onImageError={(src) => {
            keepPreviewFocus();
            setFailedImageSrc(src);
          }}
        />
      )}
      <div hidden={maximize} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {(loading || error || ordered.length === 0) && (
          <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
            {loading
              ? gt`Loading recent media…`
              : error
                ? gt`Some media could not be loaded. Try refreshing.`
                : gt`No images or HTML previews yet.`}
          </p>
        )}
        <ul className="grid gap-0.5 p-2">
          {ordered.map((item) => (
            <li
              key={item.id}
              className="group/media-row relative flex min-w-0 items-center rounded-md has-[[aria-pressed=true]]:bg-accent"
            >
              <button
                type="button"
                aria-pressed={item.id === selectedId}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-start outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => selectItem(item.id)}
              >
                <MediaThumbnail item={item} />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span dir="auto" className="truncate text-xs font-medium">
                    {item.name}
                  </span>
                  <span dir="auto" className="truncate text-xs text-muted-foreground">
                    {item.threadTitle}
                  </span>
                </span>
                <time
                  dateTime={item.createdAt}
                  className="hidden shrink-0 text-2xs text-muted-foreground tabular-nums sm:block"
                >
                  {formatDateTimeTimestamp(item.createdAt, timestampFormat)}
                </time>
              </button>
              <div className="pr-1 opacity-0 focus-within:opacity-100 group-hover/media-row:opacity-100 pointer-coarse:opacity-100">
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Open source thread for ${{ name: item.name }}`}
                      onClick={() => openSource(item)}
                    />
                  }
                  label={gt`Open source thread`}
                >
                  <ArrowUpRightIcon aria-hidden />
                </SharedTooltipTrigger>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
