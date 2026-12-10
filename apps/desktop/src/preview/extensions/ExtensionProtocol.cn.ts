export const BRIDGE_URL_ARGUMENT_PREFIX = "--t3code-cn-bridge-url=";
export const BRIDGE_URL_SYNC_CHANNEL = "t3code-cn:bridge-url-sync";
const LOOPBACK_BRIDGE_URL_PATTERN = /^http:\/\/127\.0\.0\.1:\d+$/;

export function extractBridgeBaseUrl(argv: ReadonlyArray<string>): string | null {
  for (const arg of argv) {
    if (!arg.startsWith(BRIDGE_URL_ARGUMENT_PREFIX)) continue;
    const candidate = arg.slice(BRIDGE_URL_ARGUMENT_PREFIX.length).trim();
    if (LOOPBACK_BRIDGE_URL_PATTERN.test(candidate)) return candidate;
  }
  return null;
}
