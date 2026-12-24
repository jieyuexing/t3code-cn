import { useGT } from "gt-react";
import { ImagesIcon } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Sheet, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

const MediaDrawer = lazy(() => import("./MediaDrawer.cn"));

export function MediaDrawerControl() {
  const gt = useGT();
  const title = gt`Media drawer`;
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
      <span className="flex shrink-0 [-webkit-app-region:no-drag]">
        <SharedTooltipTrigger
          render={
            <Button
              ref={triggerRef}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={title}
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen(true)}
            />
          }
          label={title}
        >
          <ImagesIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
      <SheetPopup
        side="right"
        finalFocus={triggerRef}
        transitionDurationMs={0}
        showCloseButton={false}
        portalClassName="[--z-sheet:51]"
        className={`w-full wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))] ${expanded ? "max-w-none" : "max-w-xl"}`}
      >
        <SheetTitle className="sr-only">{title}</SheetTitle>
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
  );
}
