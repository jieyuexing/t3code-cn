import { useGT } from "gt-react";
import { ChevronRightIcon, ImagesIcon } from "lucide-react";
import { createContext, lazy, Suspense, useContext, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { Button } from "~/components/ui/button";
import { Sheet, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

const MediaDrawer = lazy(() => import("./MediaDrawer.cn"));

type MediaDrawerEntryLocation = "header" | "details";

const MediaDrawerEntryContext = createContext<{
  location: MediaDrawerEntryLocation;
  open: boolean;
  openDrawer: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
} | null>(null);

export function useMediaDrawerEntry(location: MediaDrawerEntryLocation) {
  const gt = useGT();
  const entry = useContext(MediaDrawerEntryContext);
  if (entry?.location !== location) return null;
  const triggerProps = {
    ref: entry.triggerRef,
    "aria-haspopup": "dialog" as const,
    "aria-expanded": entry.open,
    onClick: entry.openDrawer,
  };

  if (location === "details") {
    return (
      <ThreadDetailsControl {...triggerProps}>
        <ImagesIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
          {gt({ context: "cross-thread image and HTML previews" })`Media library`}
        </span>
        <ChevronRightIcon
          className={`ms-auto rtl:rotate-180 ${THREAD_DETAILS_PANEL_CHEVRON_CLASS}`}
          aria-hidden
        />
      </ThreadDetailsControl>
    );
  }

  const title = gt`Media drawer`;
  return (
    <span className="flex shrink-0 [-webkit-app-region:no-drag]">
      <SharedTooltipTrigger
        render={
          <Button {...triggerProps} size="icon-xs" variant="ghost-muted" aria-label={title} />
        }
        label={title}
      >
        <ImagesIcon aria-hidden />
      </SharedTooltipTrigger>
    </span>
  );
}

export function MediaDrawerControl({
  location,
  children,
}: {
  location: MediaDrawerEntryLocation | null;
  children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const imageSurfaceRef = useRef<HTMLDivElement>(null);
  const resizePreview = (next: boolean) => {
    const surface = imageSurfaceRef.current;
    if (surface?.contains(surface.ownerDocument.activeElement)) {
      surface.focus({ preventScroll: true });
    }
    setExpanded(next);
  };
  const close = () => {
    setOpen(false);
    setExpanded(false);
  };

  return (
    <MediaDrawerEntryContext
      value={location ? { location, open, openDrawer: () => setOpen(true), triggerRef } : null}
    >
      {children}
      <Sheet
        open={open}
        onOpenChange={(next, details) => {
          if (next) return;
          if (details.reason === "escape-key" && (details.event.repeat || expanded)) {
            details.cancel();
            if (!details.event.repeat) resizePreview(false);
          } else {
            close();
          }
        }}
      >
        <SheetPopup
          side="right"
          finalFocus={triggerRef}
          transitionDurationMs={0}
          showCloseButton={false}
          portalClassName="[--z-sheet:51]"
          className={`w-full wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))] ${expanded ? "max-w-none" : "max-w-xl"}`}
        >
          <SheetTitle className="sr-only">{gt`Media drawer`}</SheetTitle>
          {open ? (
            <Suspense
              fallback={<p className="px-4 py-3 text-sm text-muted-foreground">{gt`Loading…`}</p>}
            >
              <MediaDrawer
                expanded={expanded}
                setExpanded={resizePreview}
                onClose={close}
                imageSurfaceRef={imageSurfaceRef}
              />
            </Suspense>
          ) : null}
        </SheetPopup>
      </Sheet>
    </MediaDrawerEntryContext>
  );
}
