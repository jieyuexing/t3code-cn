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
  let fence: string | null = null;
  return text.split("\n").map((line) => {
    // 围栏代码块里的 `- [ ]` 是示例，按原文显示，不能变成会改写正文的勾选框。
    const marker = /^\s*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1];
    const literal = fence !== null || marker !== undefined;
    if (fence === null) fence = marker ?? null;
    else if (marker?.startsWith(fence) && line.trim() === marker) fence = null;
    const item = literal ? ({ kind: "text", body: line } as const) : parseLine(line);
    const indent =
      item.kind === "task" || item.kind === "bullet"
        ? Math.min(/^\s*/.exec(line)![0].replaceAll("\t", "    ").length, 12)
        : 0;
    const offset = lineStart;
    lineStart += line.length + 1;
    let partStart = 0;
    const spans = literal ? [line] : item.body.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
    const parts = spans.map((part, index) => {
      const key = partStart;
      partStart += part.length;
      return {
        key: (index % 2 ? "span-" : "text-") + key,
        text: index % 2 === 0 ? part : part.startsWith("`") ? part.slice(1, -1) : part.slice(2, -2),
        style: index % 2 === 0 ? "plain" : part.startsWith("`") ? "code" : "bold",
      };
    });
    return { offset, item, indent, parts };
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
  const waiting = new Map<string, { text: string; result: Promise<LocalNote> }>();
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
    // 每次写入都是整篇正文，排队中的旧版本直接换成最新一份，慢存储上不会越积越多。
    write: (key: string, text: string): Promise<LocalNote> => {
      const queued = waiting.get(key);
      if (queued) {
        queued.text = text;
        return queued.result;
      }
      const result = sequence(key, async (): Promise<LocalNote> => {
        const latest = waiting.get(key)?.text ?? text;
        waiting.delete(key);
        try {
          await files.write(key, latest);
          failed.delete(key);
          return { text: latest, status: "ready" };
        } catch {
          failed.set(key, latest);
          return { text: latest, status: "unsaved" };
        }
      });
      waiting.set(key, { text, result });
      return result;
    },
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
