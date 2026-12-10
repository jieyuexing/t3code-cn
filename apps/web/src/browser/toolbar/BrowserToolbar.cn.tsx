/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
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
  annotate: { label: "标注元素", icon: <MousePointerClick className="size-3.5" /> },
  capture: { label: "截图 / 录屏", icon: <Camera className="size-3.5" /> },
  pip: { label: "画中画", icon: <PictureInPicture2 className="size-3.5" /> },
  "new-tab": { label: "新建网页标签", icon: <Plus className="size-3.5" /> },
  bookmarks: { label: "书签", icon: <Bookmark className="size-3.5" /> },
  star: { label: "收藏此页", icon: <Star className="size-3.5" /> },
  ai: { label: "AI 菜单", icon: <Bot className="size-3.5" /> },
  extensions: { label: "油猴扩展", icon: <Puzzle className="size-3.5" /> },
  companion: { label: "伴随侧栏", icon: <PanelRightOpen className="size-3.5" /> },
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
          <DialogTitle>自定义浏览器工具栏</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <p className="mb-3 text-xs text-muted-foreground">
            拖拽或用上下箭头调整按钮顺序，用开关隐藏或显示不需要的图标。右键工具栏图标区也可随时打开此面板。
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
                    {meta.label}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === 0}
                      aria-label={`上移 ${meta.label}`}
                      onClick={() => moveItem(id, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === order.length - 1}
                      aria-label={`下移 ${meta.label}`}
                      onClick={() => moveItem(id, 1)}
                    >
                      <ArrowDown />
                    </Button>
                  </div>
                  <Switch
                    checked={visible}
                    aria-label={`显示 ${meta.label}`}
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
            恢复默认
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
            完成
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
