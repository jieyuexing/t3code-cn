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
  const close = () => {
    setOpen(false);
    setExpanded(false);
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        if (expanded && details.reason === "escape-key") {
          details.cancel();
          setExpanded(false);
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
        className={expanded ? "w-full max-w-none" : "w-full max-w-xl"}
      >
        <SheetTitle className="sr-only">{title}</SheetTitle>
        {open ? (
          <Suspense
            fallback={<p className="px-4 py-3 text-sm text-muted-foreground">{gt`Loading…`}</p>}
          >
            <MediaDrawer expanded={expanded} setExpanded={setExpanded} onClose={close} />
          </Suspense>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
