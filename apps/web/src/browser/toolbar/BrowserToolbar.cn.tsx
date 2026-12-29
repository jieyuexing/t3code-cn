import { useMessages, msg, T, useGT } from "gt-react";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Bot,
  Camera,
  GripVertical,
  MousePointerClick,
  PanelRightOpen,
  PictureInPicture2,
  Plus,
  Puzzle,
  RotateCcw,
  Star,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import {
  BROWSER_TOOLBAR_ITEMS,
  useBrowserToolbarStore,
  type BrowserToolbarItemId,
} from "./browserToolbarStore.cn";

const ITEM_META: Record<
  BrowserToolbarItemId,
  { readonly label: string; readonly icon: ReactNode }
> = {
  annotate: { label: msg("Annotate"), icon: <MousePointerClick className="size-3.5" /> },
  capture: { label: msg("Screenshot / recording"), icon: <Camera className="size-3.5" /> },
  pip: { label: msg("Picture-in-picture"), icon: <PictureInPicture2 className="size-3.5" /> },
  "new-tab": { label: msg("New browser tab"), icon: <Plus className="size-3.5" /> },
  bookmarks: { label: msg("Bookmarks"), icon: <Bookmark className="size-3.5" /> },
  star: { label: msg("Bookmark this page"), icon: <Star className="size-3.5" /> },
  ai: { label: msg("AI menu"), icon: <Bot className="size-3.5" /> },
  extensions: { label: msg("Userscripts"), icon: <Puzzle className="size-3.5" /> },
  companion: { label: msg("Companion sidebar"), icon: <PanelRightOpen className="size-3.5" /> },
};

/** Wraps one customizable browser toolbar item, applying user visibility and CSS flex order. */
export function BrowserToolbarItem(props: {
  readonly id: BrowserToolbarItemId;
  readonly children: ReactNode;
}) {
  const order = useBrowserToolbarStore((state) => state.order);
  const hidden = useBrowserToolbarStore((state) => state.hidden);
  const setCustomizeOpen = useBrowserToolbarStore((state) => state.setCustomizeOpen);
  if (hidden.includes(props.id)) return null;
  const orderIndex = order.indexOf(props.id);
  return (
    <span
      className="inline-flex shrink-0 items-center"
      style={{ order: 10 + (orderIndex >= 0 ? orderIndex : BROWSER_TOOLBAR_ITEMS.length) }}
      data-browser-toolbar-item={props.id}
      onContextMenu={(event) => {
        event.preventDefault();
        setCustomizeOpen(true);
      }}
    >
      {props.children}
    </span>
  );
}

/** Provides visibility, flex order, and context-menu handlers for upstream toolbar buttons. */
export function useBrowserToolbarControl() {
  const order = useBrowserToolbarStore((state) => state.order);
  const hidden = useBrowserToolbarStore((state) => state.hidden);
  const setCustomizeOpen = useBrowserToolbarStore((state) => state.setCustomizeOpen);
  return {
    isHidden: (id: BrowserToolbarItemId) => hidden.includes(id),
    orderStyle: (id: BrowserToolbarItemId) => {
      const idx = order.indexOf(id);
      return { order: 10 + (idx >= 0 ? idx : BROWSER_TOOLBAR_ITEMS.length) };
    },
    onContextMenu: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      setCustomizeOpen(true);
    },
  };
}

export function BrowserToolbarCustomizeDialog() {
  const gt = useGT();
  const resolve = useMessages();
  const open = useBrowserToolbarStore((state) => state.customizeOpen);
  const setOpen = useBrowserToolbarStore((state) => state.setCustomizeOpen);
  const order = useBrowserToolbarStore((state) => state.order);
  const hidden = useBrowserToolbarStore((state) => state.hidden);
  const toggleVisible = useBrowserToolbarStore((state) => state.toggleVisible);
  const moveItem = useBrowserToolbarStore((state) => state.moveItem);
  const reorderItems = useBrowserToolbarStore((state) => state.reorderItems);
  const reset = useBrowserToolbarStore((state) => state.reset);
  const [draggingId, setDraggingId] = useState<BrowserToolbarItemId | null>(null);
  const [dragOverId, setDragOverId] = useState<BrowserToolbarItemId | null>(null);

  if (!open) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>Customize browser toolbar</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <p className="mb-3 text-xs text-muted-foreground">
            <T>
              Drag or use the arrows to reorder buttons. Toggle each icon’s visibility. Right-click
              the toolbar icons to reopen this panel.
            </T>
          </p>
          <div className="space-y-1" data-browser-toolbar-customize-list>
            {order.map((id, index) => {
              const meta = ITEM_META[id];
              const visible = !hidden.includes(id);
              const isDropTarget = dragOverId === id && draggingId !== null && draggingId !== id;
              return (
                <div
                  key={id}
                  draggable
                  data-browser-toolbar-customize-row={id}
                  onDragStart={(event) => {
                    setDraggingId(id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", id);
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (draggingId && draggingId !== id) {
                      setDragOverId(id);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverId === id) setDragOverId(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (draggingId && draggingId !== id) {
                      reorderItems(draggingId, id);
                    }
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  className={cn(
                    "flex items-center gap-2 rounded-md border border-border/60 bg-background px-2 py-1.5 text-sm transition-colors",
                    draggingId === id && "opacity-50",
                    isDropTarget && "border-primary bg-accent/40",
                  )}
                >
                  <GripVertical
                    aria-hidden
                    className="size-3.5 shrink-0 cursor-grab text-muted-foreground"
                  />
                  <span className="shrink-0 text-muted-foreground">{meta.icon}</span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-xs font-medium",
                      !visible && "text-muted-foreground line-through",
                    )}
                  >
                    {resolve(meta.label)}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === 0}
                      aria-label={gt`Move ${{ label: resolve(meta.label) }} up`}
                      onClick={() => moveItem(id, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === order.length - 1}
                      aria-label={gt`Move ${{ label: resolve(meta.label) }} down`}
                      onClick={() => moveItem(id, 1)}
                    >
                      <ArrowDown />
                    </Button>
                  </div>
                  <Switch
                    checked={visible}
                    aria-label={gt({
                      context: "show a browser toolbar button",
                    })`Show ${{ label: resolve(meta.label) }}`}
                    onCheckedChange={() => toggleVisible(id)}
                  />
                </div>
              );
            })}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare" className="items-center sm:justify-between">
          <Button type="button" variant="ghost" size="sm" onClick={reset}>
            <RotateCcw className="size-3.5" />
            <T>Restore defaults</T>
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
