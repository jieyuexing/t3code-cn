import type { LocalNote, createThreadNoteStorage } from "@t3tools/client-runtime/thread-notes-cn";
import { useEffect, useState } from "react";

const loading: LocalNote = { text: "", status: "loading" };

/** 每个编辑器以完整存储键挂载。读取期间没有可编辑字段。 */
export function useThreadNote(
  storage: ReturnType<typeof createThreadNoteStorage>,
  storageKey: string,
) {
  const [note, setNote] = useState(loading);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 读取本机文件，卸载后丢弃旧读回结果
  useEffect(() => {
    let current = true;
    void storage.read(storageKey).then((saved) => {
      if (current) setNote(saved);
    });
    return () => {
      current = false;
    };
  }, [storage, storageKey]);

  const save = (text: string) => {
    const pending = { text, status: "saving" } as const;
    setNote(pending);
    void storage.write(storageKey, text).then((saved) => {
      setNote((current) => (current === pending ? saved : current));
    });
  };
  const retry = () => {
    if (note.status === "unreadable") {
      setNote(loading);
      void storage.read(storageKey).then(setNote);
    } else {
      save(note.text);
    }
  };
  return { note, save, retry };
}
