import { BROWSER_EXCERPT_MAX_URL } from "@t3tools/contracts/browserExcerpts.cn";

const sensitiveHost =
  /^(?:login|signin|logon|sso|auth|oauth|accounts?|bank(?:ing)?|pay(?:ments?)?|checkout|secure)$/i;
const sensitivePath =
  /^(?:login|logon|signin|signup|oauth2?|authorize|auth(?:enticate)?|sso|saml|password|passwd|resetpassword|forgotpassword|changepassword|checkout|pay(?:ments?)?|bank(?:ing)?|billing|wallet|accounts?|mfa)$/i;
const secretWord = /token|secret|password|passwd|apikey|session|sessid|signature|credential/i;
const secretKey = /^(?:pwd|otp|sig|key|sid|authorization|cookie)$/i;
const control = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;

function key(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.(?:php|html?|aspx|jsp|do)$/u, "")
    .replace(/[^a-z0-9]/gu, "");
}

function hasCredentialParams(params: URLSearchParams): boolean {
  const pairs = Array.from(params);
  const names = new Set(pairs.map(([name]) => key(name)));
  if (names.has("code") && names.has("state")) return true;
  return pairs.some(([name, value]) => {
    const normalized = key(name);
    return (
      secretWord.test(normalized) ||
      secretKey.test(normalized) ||
      /(?:[?&#;]|^)(?:code|state|[^?&#;=]*token[^?&#;=]*)=/iu.test(value) ||
      /https?:\/\/[^/\s@]+@/iu.test(value) ||
      control.test(value)
    );
  });
}

// Haken 入库时仍会检查敏感链接。此处先拦截，不把摘录原文交给子进程。
export function safeBrowserExcerptSource(raw: string): URL | null {
  if (raw.length > BROWSER_EXCERPT_MAX_URL || control.test(raw)) return null;
  const url = URL.parse(raw);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.length > BROWSER_EXCERPT_MAX_URL
  ) {
    return null;
  }
  const host = url.hostname.replace(/\.$/u, "");
  if (
    !host.includes(".") ||
    /^\d+(?:\.\d+){3}$/u.test(host) ||
    /\.(?:localhost|local|internal|lan|home\.arpa|onion)$/iu.test(host) ||
    host.split(".").some((label) => sensitiveHost.test(key(label)))
  ) {
    return null;
  }
  try {
    const path = decodeURIComponent(url.pathname);
    const hash = decodeURIComponent(url.hash.slice(1));
    const hashPath = hash.split("?")[0] ?? "";
    const hashParams =
      hash.startsWith("/") || hash.startsWith("!") ? (hash.split("?")[1] ?? "") : hash;
    if (control.test(path) || control.test(hash)) return null;
    for (const segment of `${path}/${hashPath}`.split("/")) {
      const [name = "", ...parameters] = segment.split(";");
      if (
        sensitivePath.test(key(name)) ||
        hasCredentialParams(new URLSearchParams(parameters.join("&")))
      ) {
        return null;
      }
    }
    if (
      hasCredentialParams(url.searchParams) ||
      hasCredentialParams(new URLSearchParams(hashParams))
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return url;
}
