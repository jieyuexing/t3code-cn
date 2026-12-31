import { previewLines, toggleTask } from "@t3tools/client-runtime/thread-notes-cn";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { readNote, saveNote } from "./notesStorage.cn";

export function useThreadNotesCopy() {
  const gt = useGT();
  return {
    edit: gt`Edit`,
    preview: gt`Preview`,
    name: gt`Thread notes`,
    saved: gt`Saved locally`,
    empty: gt`Local only`,
    unreadable: gt`Cannot read notes. Check browser storage permissions and retry.`,
    unsaved: gt`Not saved. Copy your note before leaving, or free up space and retry.`,
    retry: gt`Retry`,
    example: gt`# Heading
- [ ] To-do`,
    blank: gt`Switch to Edit to start a note.`,
    task: gt`To-do`,
    privacy: gt`Never sent to the agent or written to the project`,
  };
}

export function ThreadNotes({ storageKey }: { storageKey: string }) {
  const [note, setNote] = useState(() => readNote(storageKey));
  const [preview, setPreview] = useState(false);
  const t = useThreadNotesCopy();
  const blocked = note.status === "unreadable";
  const error = blocked || note.status === "unsaved";
  const save = (text: string) => setNote(saveNote(storageKey, text));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 订阅其他窗口对同一笔记的写入，避免下次编辑用旧全文覆盖
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return;
      if (event.key === storageKey || event.key === null) setNote(readNote(storageKey));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [storageKey]);

  return (
    <section
      aria-label={t.name}
      className="flex h-full min-h-0 min-w-0 flex-col text-sm leading-relaxed text-foreground"
    >
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2.5">
        <div className="flex rounded-lg bg-muted p-0.5">
          {[t.edit, t.preview].map((label, index) => {
            const active = preview === Boolean(index);
            return (
              <button
                key={label}
                type="button"
                aria-pressed={active}
                disabled={blocked}
                onClick={() => setPreview(Boolean(index))}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-0.75 text-xs",
                  active ? "bg-background font-medium shadow-xs" : "text-muted-foreground",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
        {!error && (
          <span
            role="status"
            aria-description={t.privacy}
            className="ms-auto text-xs text-muted-foreground"
          >
            {t[note.status]}
          </span>
        )}
      </header>
      {error && (
        <div role="alert" className="border-b p-3 [overflow-wrap:anywhere]">
          {t[note.status]}{" "}
          <button
            type="button"
            className="cursor-pointer underline"
            onClick={() => (blocked ? setNote(readNote(storageKey)) : save(note.text))}
          >
            {t.retry}
          </button>
        </div>
      )}
      {preview ? (
        <div
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto px-4 py-3 whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {!note.text && <span className="text-muted-foreground">{t.blank}</span>}
          {previewLines(note.text).map(({ item, offset, indent, parts }, index) => {
            const body = parts.map(({ key, text, style }) => {
              if (style === "code")
                return (
                  <code key={key} className="rounded bg-muted px-1 py-px">
                    {text}
                  </code>
                );
              if (style === "bold") return <strong key={key}>{text}</strong>;
              return text;
            });
            switch (item.kind) {
              case "heading":
                return (
                  <div
                    key={offset}
                    role="heading"
                    aria-level={item.level}
                    className="mt-1 mb-1.5 font-semibold"
                    style={{ fontSize: 22 - item.level * 2 }}
                  >
                    {body}
                  </div>
                );
              case "task":
                return (
                  <label
                    key={offset}
                    className="flex cursor-pointer items-start gap-2 py-0.5"
                    style={{ marginInlineStart: indent * 8 }}
                  >
                    <input
                      type="checkbox"
                      checked={item.checked}
                      className="mt-1 shrink-0"
                      onChange={() => save(toggleTask(note.text, index))}
                    />
                    <span
                      className={item.checked ? "text-muted-foreground line-through" : undefined}
                    >
                      {item.body ? body : t.task}
                    </span>
                  </label>
                );
              case "bullet":
                return (
                  <div key={offset} style={{ marginInlineStart: indent * 8 }}>
                    •　{body}
                  </div>
                );
              case "text":
                return <div key={offset}>{item.body ? body : <br />}</div>;
            }
          })}
        </div>
      ) : (
        <textarea
          aria-label={t.name}
          value={note.text}
          disabled={blocked}
          spellCheck={false}
          autoComplete="off"
          placeholder={blocked ? "" : t.example}
          onChange={(event) => save(event.currentTarget.value)}
          className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-3.5 -outline-offset-3"
        />
      )}
    </section>
  );
}
