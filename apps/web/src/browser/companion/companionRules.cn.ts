import type { CompanionRule } from "./types.cn";

const MAX_PATTERN_LENGTH = 512;

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** `*` matches any run of characters; found part by part, so no pattern can make matching slow. */
function globMatch(text: string, pattern: string): boolean {
  const [first = "", ...rest] = pattern.split("*");
  const last = rest.pop() ?? "";
  if (!text.startsWith(first)) return false;
  let at = first.length;
  for (const part of rest) {
    const found = text.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return text.length - at >= last.length && text.endsWith(last);
}

/**
 * A pattern with `*` is matched against the whole address (with the scheme when the pattern names
 * one, without it otherwise); one without `*` is a prefix of the address without scheme, ending at a
 * path boundary. Matching ignores case. An empty, over-long or unparsable input never matches.
 */
export function matchCompanionUrl(url: string, pattern: string): boolean {
  const parsed = parseHttpUrl(url);
  const wanted = pattern.trim().toLowerCase();
  if (parsed === null || wanted === "" || wanted.length > MAX_PATTERN_LENGTH) return false;
  const full = parsed.href.toLowerCase();
  const bare = full.replace(/^https?:\/\//, "");
  const hasScheme = /^https?:\/\//.test(wanted);
  if (wanted.includes("*")) {
    return globMatch(hasScheme ? full : bare, wanted);
  }
  const prefix = wanted.replace(/^https?:\/\//, "");
  if (hasScheme && !wanted.startsWith(`${parsed.protocol}//`)) return false;
  if (!bare.startsWith(prefix)) return false;
  return (
    prefix.endsWith("/") || bare.length === prefix.length || /^[/?#]/.test(bare[prefix.length]!)
  );
}

/** The pattern "remember this page" saves: origin + path (no `*`), so matching stops at a path boundary. */
export function deriveDefaultPattern(url: string): string {
  const parsed = parseHttpUrl(url);
  if (parsed === null) return "";
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

export function findMatchingRule(
  url: string,
  rules: ReadonlyArray<CompanionRule>,
): CompanionRule | null {
  let best: CompanionRule | null = null;
  for (const rule of rules) {
    if (!matchCompanionUrl(url, rule.urlPattern)) continue;
    if (best === null || rule.urlPattern.length > best.urlPattern.length) {
      best = rule;
    }
  }
  return best;
}
