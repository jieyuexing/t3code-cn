import type { DesktopDiscoveredSshHost } from "@t3tools/contracts/ipc";

export type SshEntryKind = "directory" | "file" | "link" | "other";

export interface SshEntry {
  readonly name: string;
  readonly kind: SshEntryKind;
}

export interface SshListing {
  readonly path: string;
  readonly entries: ReadonlyArray<SshEntry>;
  readonly truncated: boolean;
}

const SAFE_SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const IPV4_ADDRESS =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const ENTRY_KINDS: ReadonlySet<string> = new Set(["directory", "file", "link", "other"]);

/** An alias reaches a shell command line, so only plain non-IP host names pass; no options, spaces or metacharacters. */
export function isSafeSshAlias(alias: string): boolean {
  return SAFE_SSH_ALIAS.test(alias) && !IPV4_ADDRESS.test(alias);
}

type SshHostIdentity = Pick<DesktopDiscoveredSshHost, "alias" | "source">;

/** The local server lists only aliases written explicitly in the user's ssh config; known-hosts entries and IPs never qualify. */
function isSelectableSshHost(host: SshHostIdentity): boolean {
  return host.source === "ssh-config" && isSafeSshAlias(host.alias);
}

/** `exec` replaces the login shell, so the terminal ends when ssh ends and never looks connected afterwards. */
export function sshConnectCommand(host: SshHostIdentity): string | null {
  return isSelectableSshHost(host) ? `exec ssh -- ${host.alias}` : null;
}

export function joinSshPath(parent: string, name: string): string {
  return parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
}

export function sshSessionKey(environmentId: string, threadId: string): string {
  return JSON.stringify([environmentId, threadId]);
}

export function parseSshListing(value: unknown): SshListing | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.path !== "string" || !record.path.startsWith("/")) return null;
  if (!Array.isArray(record.entries)) return null;
  const entries: Array<SshEntry> = [];
  for (const raw of record.entries) {
    if (typeof raw !== "object" || raw === null) return null;
    const { name, kind } = raw as Record<string, unknown>;
    if (typeof name !== "string" || name.length === 0 || name.includes("/")) return null;
    if (name === "." || name === "..") return null;
    if (typeof kind !== "string" || !ENTRY_KINDS.has(kind)) return null;
    entries.push({ name, kind: kind as SshEntryKind });
  }
  return { path: record.path, entries, truncated: record.truncated === true };
}

/** Starred hosts first, each group keeping discovery order; only explicit ssh-config aliases appear. */
export function arrangeSshHosts(
  hosts: ReadonlyArray<DesktopDiscoveredSshHost>,
  favorites: ReadonlyArray<string>,
): ReadonlyArray<DesktopDiscoveredSshHost> {
  const starred = new Set(favorites);
  const safe = hosts.filter(isSelectableSshHost);
  return [
    ...safe.filter((host) => starred.has(host.alias)),
    ...safe.filter((host) => !starred.has(host.alias)),
  ];
}

export type SshSessionPhase = "launching" | "ready" | "failed";
export type TerminalStatus = "starting" | "running" | "exited" | "error" | "closed";
export type SshTerminalState = "starting" | "running" | "ended";

/** A running terminal only means ssh is still alive, possibly waiting at a host-key or login prompt. */
export function sshTerminalState(
  phase: SshSessionPhase,
  terminalStatus: TerminalStatus | null,
): SshTerminalState {
  if (phase === "failed") return "ended";
  if (phase === "launching") return "starting";
  if (terminalStatus === "running") return "running";
  return terminalStatus === "exited" || terminalStatus === "error" || terminalStatus === "closed"
    ? "ended"
    : "starting";
}

/** Whether a recorded terminal may be reused; an unknown status counts as alive so a late status list never loses a session. */
export function isSshTerminalReusable(
  phase: SshSessionPhase,
  terminalStatus: TerminalStatus | null,
): boolean {
  return phase !== "failed" && sshTerminalState(phase, terminalStatus) !== "ended";
}
