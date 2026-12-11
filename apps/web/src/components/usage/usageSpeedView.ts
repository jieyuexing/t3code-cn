import { splitSparseRows, type SpeedRanking } from "@t3tools/shared/usageSpeed";

// Ids that are gateway aliases rather than the model's own name.
const NAME_ALIASES: Readonly<Record<string, string>> = {
  "deepseek-flash": "DeepSeek V4.1 Flash",
};
const EFFORT_SUFFIX = /-(extra-low|xhigh|high|medium|low|minimal)$/;
const DATE_SUFFIX = /-\d{8}$/;

function titleToken(token: string): string {
  const lower = token.toLowerCase();
  if (lower === "gpt") return "GPT";
  if (lower === "oss") return "OSS";
  if (lower === "deepseek") return "DeepSeek";
  if (/^v\d/.test(lower)) return `V${token.slice(1)}`;
  if (/^\d+[a-z]$/.test(lower)) return token.toUpperCase();
  return token.charAt(0).toUpperCase() + token.slice(1);
}

/** "claude-opus-5-5" becomes "Claude Opus 5.5"; an effort suffix is kept in parentheses. */
export function modelDisplayName(model: string): string {
  const id = model.slice(model.lastIndexOf("/") + 1);
  const alias = NAME_ALIASES[id];
  if (alias !== undefined) return alias;
  const effort = EFFORT_SUFFIX.exec(id)?.[1];
  const base = id
    .replace(EFFORT_SUFFIX, "")
    .replace(DATE_SUFFIX, "")
    .replace(/-build$/, "");
  const words: string[] = [];
  let digits: string[] = [];
  const flush = () => {
    if (digits.length > 0) words.push(digits.join("."));
    digits = [];
  };
  for (const token of base.split("-")) {
    if (/^\d+$/.test(token)) {
      digits.push(token);
      continue;
    }
    flush();
    words.push(titleToken(token));
  }
  flush();
  // GPT's version or family attaches to the name: "GPT-6.1 Sol", "GPT-OSS 120B".
  const name =
    words[0] === "GPT" && words[1] !== undefined && /^(\d|OSS$)/.test(words[1])
      ? [`GPT-${words[1]}`, ...words.slice(2)].join(" ")
      : words.join(" ");
  return effort === undefined ? name : `${name} (${effort})`;
}

/** Tokens per second: one decimal below 100, whole numbers above. */
export function formatRate(value: number): string {
  return value >= 100 ? String(Math.round(value)) : value.toFixed(1);
}

export function formatSeconds(value: number): string {
  return `${value < 10 ? value.toFixed(1) : String(Math.round(value))} s`;
}

export function speedModelLabel(row: Pick<SpeedRanking, "model" | "tier">): string {
  const name = modelDisplayName(row.model);
  return row.tier === undefined ? name : `${name} (${row.tier})`;
}

/** The rate a row's bar shows: long-output speed, else every request's speed, and whether it is thin. */
export function speedBarValue(row: SpeedRanking): { value: number; thin: boolean } {
  return row.longRate === null
    ? { value: row.allRate ?? 0, thin: true }
    : { value: row.longRate, thin: row.lowSample };
}

/** Bar widths as a share of the fastest bar. */
export function speedBarShares(rows: readonly SpeedRanking[]): number[] {
  const values = rows.map((row) => speedBarValue(row).value);
  const peak = Math.max(0, ...values);
  return values.map((value) => (peak > 0 ? value / peak : 0));
}

export function speedDay(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ms);
}

/** The rows to list: those with few long samples wait behind a toggle, and `folded` counts them. */
export function foldSpeedRows(
  ranking: readonly SpeedRanking[],
  expanded: boolean,
): { readonly rows: readonly SpeedRanking[]; readonly folded: number } {
  const { solid, sparse } = splitSparseRows(ranking);
  return { rows: expanded ? [...solid, ...sparse] : solid, folded: sparse.length };
}
