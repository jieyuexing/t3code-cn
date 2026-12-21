import * as NodeNet from "node:net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { discoverSshHosts } from "@t3tools/ssh/config";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import {
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_ENTRY_NAME_BYTES,
  DEFAULT_MAX_PACKET_BYTES,
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  DEFAULT_MAX_TOTAL_NAME_BYTES,
  DEFAULT_SFTP_TIMEOUT_MS,
  isSshSftpError,
  listOverSftp,
  makeSshSftpError,
} from "./sftpClient.cn.ts";

export {
  SshSftpError,
  isSshSftpError,
  type SftpListEntry,
  type SftpListResult,
  type SshSftpErrorCode,
} from "./sftpClient.cn.ts";

const MAX_ALIAS_LENGTH = 128;
const MAX_PATH_LENGTH = 4096;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/u;
const FORBIDDEN_ALIAS_CHARS = /[\s\x00-\x1f\x7f@:/\\*?!%$"'`~=[\]{}()<>|;&]/u;

export function validateSshAlias(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_ALIAS_LENGTH) return null;
  if (raw !== raw.trim()) return null;
  if (raw.startsWith("-") || raw === "." || raw === "..") return null;
  if (FORBIDDEN_ALIAS_CHARS.test(raw)) return null;
  if (NodeNet.isIP(raw) !== 0) return null;
  return raw;
}

// Backslashes in POSIX filenames are literal. Convert only drive and UNC paths.
function sftpSeparators(raw: string): string {
  return /^\/?[A-Za-z]:(?:[\\/]|$)/u.test(raw) || raw.startsWith("\\\\")
    ? raw.replaceAll("\\", "/")
    : raw;
}

export function normalizeRemoteInputPath(raw: string | undefined): string | null {
  if (raw === undefined) return ".";
  if (raw.length === 0 || raw.length > MAX_PATH_LENGTH) return null;
  if (raw.trim().length === 0) return null;
  if (CONTROL_CHAR_PATTERN.test(raw)) return null;
  const slashed = sftpSeparators(raw);
  // Drive-only Windows paths like `C:` are relative to drive cwd; anchor to drive root.
  if (/^[A-Za-z]:$/u.test(slashed)) {
    return `${slashed}/`;
  }
  return slashed;
}

/** Canonicalizes POSIX and Windows SFTP REALPATH outputs into an absolute `/` SFTP path. */
export function canonicalizeRemoteSftpPath(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_PATH_LENGTH) return null;
  if (CONTROL_CHAR_PATTERN.test(raw)) return null;
  let normalized = sftpSeparators(raw);
  if (/^[A-Za-z]:(?:\/|$)/u.test(normalized)) {
    normalized = `/${normalized}`;
  }
  if (!normalized.startsWith("/")) return null;
  if (/^\/+$/u.test(normalized)) return "/";
  if (/^\/[A-Za-z]:$/u.test(normalized)) return `${normalized}/`;
  if (/^\/[A-Za-z]:\/+$/u.test(normalized)) return `/${normalized[1]}:/`;
  return normalized.replace(/\/+$/u, "");
}

export function buildSshSftpArgs(
  alias: string,
  configPath: string,
  timeoutMs: number = DEFAULT_SFTP_TIMEOUT_MS,
): ReadonlyArray<string> {
  const connectTimeoutSeconds = Math.max(1, Math.min(30, Math.ceil(timeoutMs / 1000)));
  return [
    "-F",
    configPath,
    "-s",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "KbdInteractiveAuthentication=no",
    "-o",
    "PasswordAuthentication=no",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "RemoteCommand=none",
    "-o",
    "RequestTTY=no",
    "-o",
    `ConnectTimeout=${connectTimeoutSeconds}`,
    "-o",
    "ServerAliveInterval=5",
    "-o",
    "ServerAliveCountMax=2",
    "--",
    alias,
    "sftp",
  ];
}

export interface ListRemoteDirectoryInput {
  readonly alias: string;
  readonly path?: string | undefined;
}

export interface ListRemoteDirectoryOptions {
  readonly homeDir?: string | undefined;
  readonly sshCommand?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxEntries?: number | undefined;
  readonly maxPacketBytes?: number | undefined;
  readonly maxStdoutBytes?: number | undefined;
  readonly maxStderrBytes?: number | undefined;
  readonly maxEntryNameBytes?: number | undefined;
  readonly maxTotalNameBytes?: number | undefined;
}

export const listRemoteDirectory = Effect.fn("CnSsh.listRemoteDirectory")(function* (
  input: ListRemoteDirectoryInput,
  options: ListRemoteDirectoryOptions = {},
) {
  const alias = validateSshAlias(input.alias);
  if (alias === null) {
    return yield* makeSshSftpError("invalid_input", 400, "SSH 别名不合法。");
  }

  const remotePath = normalizeRemoteInputPath(input.path);
  if (remotePath === null) {
    return yield* makeSshSftpError("invalid_input", 400, "远端路径不合法。");
  }

  const pathService = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const homeDir = options.homeDir ?? (yield* HostProcess.HomeDirectory);
  if (homeDir.trim().length === 0) {
    return yield* makeSshSftpError(
      "alias_not_allowed",
      403,
      "仅允许本机 SSH config 中显式配置的别名。",
    );
  }

  const discovered = yield* discoverSshHosts({ homeDir }).pipe(
    Effect.tapError((cause) => Effect.logDebug("CnSsh.discoverFailed", { cause })),
    Effect.mapError(() => makeSshSftpError("alias_not_allowed", 403, "无法读取本机 SSH config。")),
  );
  const explicitMatch = discovered.some(
    (entry) => entry.source === "ssh-config" && entry.alias === alias,
  );
  if (!explicitMatch) {
    return yield* makeSshSftpError(
      "alias_not_allowed",
      403,
      "仅允许本机 SSH config 中显式配置的别名。",
    );
  }

  const configPath = pathService.join(homeDir, ".ssh", "config");
  const timeoutMs = options.timeoutMs ?? DEFAULT_SFTP_TIMEOUT_MS;
  const command = options.sshCommand ?? (platform === "win32" ? "ssh.exe" : "ssh");
  const baseEnv = options.env ?? (yield* HostProcess.Environment);
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv, LC_ALL: "C" };
  const args = buildSshSftpArgs(alias, configPath, timeoutMs);

  return yield* Effect.tryPromise({
    try: (signal) =>
      listOverSftp({
        command,
        args,
        remotePath,
        canonicalizePath: canonicalizeRemoteSftpPath,
        env: childEnv,
        timeoutMs,
        maxEntries: options.maxEntries ?? DEFAULT_MAX_ENTRIES,
        maxPacketBytes: options.maxPacketBytes ?? DEFAULT_MAX_PACKET_BYTES,
        maxStdoutBytes: options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES,
        maxStderrBytes: options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES,
        maxEntryNameBytes: options.maxEntryNameBytes ?? DEFAULT_MAX_ENTRY_NAME_BYTES,
        maxTotalNameBytes: options.maxTotalNameBytes ?? DEFAULT_MAX_TOTAL_NAME_BYTES,
        signal,
      }),
    catch: (error) =>
      isSshSftpError(error) ? error : makeSshSftpError("sftp_error", 502, "SSH SFTP 连接失败。"),
  });
});
