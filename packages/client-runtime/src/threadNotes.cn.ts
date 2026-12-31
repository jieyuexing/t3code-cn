import { msg, type M } from "gt-i18n";

export function noteKey(environmentId: string, threadId: string) {
  return "thread-notes:v1:" + JSON.stringify([environmentId, threadId]);
}

const task = /^(\s*[-*+] +\[)([ xX])\](?: +(.*)|$)/;

export function toggleTask(text: string, line: number) {
  const lines = text.split("\n");
  if (lines[line] !== undefined) {
    lines[line] = lines[line].replace(
      task,
      (match, prefix, mark) => prefix + (mark === " " ? "x" : " ") + match.slice(prefix.length + 1),
    );
  }
  return lines.join("\n");
}

function parseLine(line: string) {
  const item = task.exec(line);
  if (item) return { kind: "task", checked: item[2] !== " ", body: item[3] ?? "" } as const;
  const heading = /^(#{1,3}) +(.+)/.exec(line);
  if (heading) return { kind: "heading", level: heading[1]!.length, body: heading[2]! } as const;
  const bullet = /^\s*[-*+] +(.+)/.exec(line);
  if (bullet) return { kind: "bullet", body: bullet[1]! } as const;
  return { kind: "text", body: line } as const;
}

export function previewLines(text: string) {
  let lineStart = 0;
  return text.split("\n").map((line) => {
    const item = parseLine(line);
    const offset = lineStart;
    lineStart += line.length + 1;
    let partStart = 0;
    const parts = item.body.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => {
      const key = partStart;
      partStart += part.length;
      return {
        key: (index % 2 ? "span-" : "text-") + key,
        text: index % 2 === 0 ? part : part.startsWith("`") ? part.slice(1, -1) : part.slice(2, -2),
        style: index % 2 === 0 ? "plain" : part.startsWith("`") ? "code" : "bold",
      };
    });
    return { offset, item, parts };
  });
}

export type LocalNote = {
  readonly text: string;
  readonly status: "loading" | "ready" | "saving" | "unreadable" | "unsaved";
};

export function createThreadNoteStorage(files: {
  readonly read: (key: string) => Promise<string | undefined>;
  readonly write: (key: string, text: string) => Promise<void>;
}) {
  const operations = new Map<string, Promise<void>>();
  const failed = new Map<string, string>();
  function sequence<T>(key: string, run: () => Promise<T>): Promise<T> {
    const result = (operations.get(key) ?? Promise.resolve()).then(run);
    const settled = result.then(
      () => {},
      () => {},
    );
    operations.set(key, settled);
    void settled.then(() => {
      if (operations.get(key) === settled) operations.delete(key);
    });
    return result;
  }

  return {
    read: (key: string): Promise<LocalNote> =>
      sequence(key, async () => {
        const draft = failed.get(key);
        if (draft !== undefined) return { text: draft, status: "unsaved" };
        try {
          return { text: (await files.read(key)) ?? "", status: "ready" };
        } catch {
          return { text: "", status: "unreadable" };
        }
      }),
    write: (key: string, text: string): Promise<LocalNote> =>
      sequence(key, async () => {
        try {
          await files.write(key, text);
          failed.delete(key);
          return { text, status: "ready" };
        } catch {
          failed.set(key, text);
          return { text, status: "unsaved" };
        }
      }),
  };
}

export function mobileThreadNoteCopy(m: M) {
  return {
    title: m(msg("Thread notes")),
    edit: m(msg("Edit")),
    preview: m(msg("Preview")),
    retry: m(msg("Retry")),
    placeholder: m(msg("Write a note or a reminder…\n\n# Heading\n- [ ] To-do")),
    empty: m(msg("Switch to Edit to start a note.")),
    task: m(msg("To-do")),
    taskDone: m(msg("Completed")),
    taskOpen: m(msg("To do")),
    privacy: m(msg("Local only. Never sent to the agent.")),
    loading: m(msg("Reading local notes…")),
    saving: m(msg("Saving locally…")),
    ready: m(msg("Saved locally")),
    unreadable: m(msg("Cannot read local notes. Retry to check local storage.")),
    unsaved: m(msg("Not saved. Copy your text before closing, or retry.")),
  };
}
