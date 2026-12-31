import { noteKey } from "@t3tools/client-runtime/thread-notes-cn";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { NotebookPenIcon } from "lucide-react";
import {
  createContext,
  use,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { ThreadNotes, useThreadNotesCopy } from "./ThreadNotes.cn";

const ThreadNotesContext = createContext<{
  storageKey: string;
  open: boolean;
  id: string;
  toggle: () => void;
  onEscape: (event: KeyboardEvent) => void;
  trigger: RefObject<HTMLButtonElement | null>;
} | null>(null);

export function ThreadNotesScope({
  threadRef,
  children,
}: {
  threadRef: ScopedThreadRef | null;
  children: ReactNode;
}) {
  const storageKey =
    threadRef === null ? null : noteKey(threadRef.environmentId, threadRef.threadId);
  const [selection, setSelection] = useState({ storageKey, open: false });
  if (selection.storageKey !== storageKey) setSelection({ storageKey, open: false });

  const open = selection.storageKey === storageKey && selection.open;
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const toggle = () => setSelection({ storageKey, open: !open });
  const onEscape = (event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    setSelection({ storageKey, open: false });
    trigger.current?.focus();
  };

  return (
    <ThreadNotesContext
      value={storageKey === null ? null : { storageKey, open, id, toggle, onEscape, trigger }}
    >
      {children}
    </ThreadNotesContext>
  );
}

export function ThreadNotesButton() {
  const notes = use(ThreadNotesContext);
  const { name } = useThreadNotesCopy();
  if (!notes) return null;
  return (
    <SharedTooltipTrigger
      label={name}
      render={
        <Button
          ref={notes.trigger}
          type="button"
          size="icon-sm"
          variant={notes.open ? "secondary" : "ghost-muted"}
          className="me-2 [-webkit-app-region:no-drag]"
          aria-label={name}
          aria-expanded={notes.open}
          aria-controls={notes.open ? notes.id : undefined}
          data-keybinding-capture={notes.open ? "" : undefined}
          onClick={notes.toggle}
          onKeyDown={notes.open ? notes.onEscape : undefined}
        />
      }
    >
      <NotebookPenIcon aria-hidden />
    </SharedTooltipTrigger>
  );
}

export function ThreadNotesCanvas({ children }: { children: ReactNode }) {
  const notes = use(ThreadNotesContext);
  const { name } = useThreadNotesCopy();
  return (
    <div
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1",
        notes?.open && "flex-col @[48rem]/thread-notes:flex-row",
      )}
    >
      {children}
      {notes?.open ? (
        <aside
          id={notes.id}
          aria-label={name}
          tabIndex={-1}
          data-keybinding-capture=""
          className="h-2/5 min-h-0 shrink-0 overflow-hidden border-t bg-background @[48rem]/thread-notes:h-auto @[48rem]/thread-notes:w-80 @[48rem]/thread-notes:border-s @[48rem]/thread-notes:border-t-0"
          onKeyDown={notes.onEscape}
        >
          <ThreadNotes key={notes.storageKey} storageKey={notes.storageKey} />
        </aside>
      ) : null}
    </div>
  );
}
