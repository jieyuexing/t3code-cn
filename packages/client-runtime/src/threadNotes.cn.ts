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

export function parseLine(line: string) {
  const item = task.exec(line);
  if (item) return { kind: "task", checked: item[2] !== " ", body: item[3] ?? "" } as const;
  const heading = /^(#{1,3}) +(.+)/.exec(line);
  if (heading) return { kind: "heading", level: heading[1]!.length, body: heading[2]! } as const;
  const bullet = /^\s*[-*+] +(.+)/.exec(line);
  if (bullet) return { kind: "bullet", body: bullet[1]! } as const;
  return { kind: "text", body: line } as const;
}
