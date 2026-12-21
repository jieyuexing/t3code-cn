// oxlint-disable effecttsgo/node-builtin-import -- SFTP v3 binary framing requires bidirectional pipes and direct process lifecycle control.
// oxlint-disable effecttsgo/global-timers -- Timeout and SIGKILL escalation timers are scoped to each spawned SSH process.
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";
import * as Schema from "effect/Schema";

export type SftpEntryKind = "directory" | "file" | "link" | "other";

export interface SftpListEntry {
  readonly name: string;
  readonly kind: SftpEntryKind;
}

export interface SftpListResult {
  readonly path: string;
  readonly entries: ReadonlyArray<SftpListEntry>;
  readonly truncated: boolean;
}

export const SshSftpErrorCodeSchema = Schema.Literals([
  "invalid_input",
  "alias_not_allowed",
  "host_key_unknown",
  "host_key_changed",
  "auth_failed",
  "not_found",
  "permission_denied",
  "not_a_directory",
  "unsupported",
  "resolve_failed",
  "connect_failed",
  "subsystem_unavailable",
  "ssh_missing",
  "timeout",
  "aborted",
  "output_limit",
  "protocol_error",
  "sftp_error",
]);
export type SshSftpErrorCode = typeof SshSftpErrorCodeSchema.Type;

export class SshSftpError extends Schema.TaggedError<SshSftpError>()("SshSftpError", {
  code: SshSftpErrorCodeSchema,
  status: Schema.Number,
  userMessage: Schema.String,
}) {
  override get message(): string {
    return this.userMessage;
  }
}

export const isSshSftpError = Schema.is(SshSftpError);

export const makeSshSftpError = (
  code: SshSftpErrorCode,
  status: number,
  userMessage: string,
): SshSftpError => new SshSftpError({ code, status, userMessage });

export interface SftpListOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly remotePath: string;
  readonly canonicalizePath: (raw: string) => string | null;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxEntries?: number | undefined;
  readonly maxPacketBytes?: number | undefined;
  readonly maxStdoutBytes?: number | undefined;
  readonly maxStderrBytes?: number | undefined;
  readonly maxEntryNameBytes?: number | undefined;
  readonly maxTotalNameBytes?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

const SSH_FXP_INIT = 1;
const SSH_FXP_VERSION = 2;
const SSH_FXP_CLOSE = 4;
const SSH_FXP_OPENDIR = 11;
const SSH_FXP_READDIR = 12;
const SSH_FXP_REALPATH = 16;
const SSH_FXP_STAT = 17;
const SSH_FXP_STATUS = 101;
const SSH_FXP_HANDLE = 102;
const SSH_FXP_NAME = 104;
const SSH_FXP_ATTRS = 105;

const SSH_FX_EOF = 1;
const SSH_FX_NO_SUCH_FILE = 2;
const SSH_FX_PERMISSION_DENIED = 3;
const SSH_FX_FAILURE = 4;
const SSH_FX_NO_CONNECTION = 6;
const SSH_FX_CONNECTION_LOST = 7;
const SSH_FX_OP_UNSUPPORTED = 8;

const SSH_FILEXFER_ATTR_SIZE = 0x00000001;
const SSH_FILEXFER_ATTR_UIDGID = 0x00000002;
const SSH_FILEXFER_ATTR_PERMISSIONS = 0x00000004;
const SSH_FILEXFER_ATTR_ACMODTIME = 0x00000008;
const SSH_FILEXFER_ATTR_EXTENDED = 0x80000000;

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

export const DEFAULT_SFTP_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_ENTRIES = 500;
export const DEFAULT_MAX_PACKET_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_STDOUT_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_STDERR_BYTES = 16 * 1024;
export const DEFAULT_MAX_ENTRY_NAME_BYTES = 1024;
export const DEFAULT_MAX_TOTAL_NAME_BYTES = 256 * 1024;
const MAX_EMPTY_READDIR_ROUNDS = 4;
const KILL_GRACE_MS = 500;

const protocolError = () =>
  makeSshSftpError("protocol_error", 502, "远端 SFTP 返回了无法解析的数据。");

const outputLimitError = () => makeSshSftpError("output_limit", 502, "SFTP 响应超出大小限制。");

class PacketReader {
  private readonly buffer: Buffer;
  private offset = 0;

  constructor(buffer: Buffer) {
    this.buffer = buffer;
  }

  get remaining(): number {
    return this.buffer.length - this.offset;
  }

  readUInt8(): number {
    if (this.remaining < 1) throw protocolError();
    const value = this.buffer.readUInt8(this.offset);
    this.offset += 1;
    return value;
  }

  readUInt32(): number {
    if (this.remaining < 4) throw protocolError();
    const value = this.buffer.readUInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  readBytes(): Buffer {
    const length = this.readUInt32();
    if (length > this.remaining) throw protocolError();
    const slice = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  readString(): string {
    return this.readBytes().toString("utf8");
  }

  skip(length: number): void {
    if (length < 0 || length > this.remaining) throw protocolError();
    this.offset += length;
  }
}

function encodeString(value: string | Buffer): Buffer {
  const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : value;
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(bytes.length, 0);
  return Buffer.concat([header, bytes]);
}

function framePacket(type: number, payload: ReadonlyArray<Buffer>): Buffer {
  let payloadBytes = 1;
  for (const part of payload) payloadBytes += part.length;
  const header = Buffer.allocUnsafe(5);
  header.writeUInt32BE(payloadBytes, 0);
  header.writeUInt8(type, 4);
  return Buffer.concat([header, ...payload]);
}

function uint32(value: number): Buffer {
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
}

function kindFromPermissions(permissions: number | null): SftpEntryKind {
  if (permissions === null) return "other";
  switch (permissions & S_IFMT) {
    case S_IFDIR:
      return "directory";
    case S_IFREG:
      return "file";
    case S_IFLNK:
      return "link";
    default:
      return "other";
  }
}

function readAttrsKind(reader: PacketReader): SftpEntryKind {
  const flags = reader.readUInt32();
  if ((flags & SSH_FILEXFER_ATTR_SIZE) !== 0) reader.skip(8);
  if ((flags & SSH_FILEXFER_ATTR_UIDGID) !== 0) reader.skip(8);
  let permissions: number | null = null;
  if ((flags & SSH_FILEXFER_ATTR_PERMISSIONS) !== 0) permissions = reader.readUInt32();
  if ((flags & SSH_FILEXFER_ATTR_ACMODTIME) !== 0) reader.skip(8);
  if ((flags & SSH_FILEXFER_ATTR_EXTENDED) !== 0) {
    const extCount = reader.readUInt32();
    // Each extended attribute pair needs at least 8 bytes (two length prefixes).
    if (extCount > Math.floor(reader.remaining / 8)) throw protocolError();
    for (let index = 0; index < extCount; index += 1) {
      reader.readBytes();
      reader.readBytes();
    }
  }
  return kindFromPermissions(permissions);
}

interface ParsedStatusPacket {
  readonly type: "status";
  readonly requestId: number;
  readonly code: number;
}

interface ParsedHandlePacket {
  readonly type: "handle";
  readonly requestId: number;
  readonly handle: Buffer;
}

interface ParsedNameEntry {
  readonly name: string;
  readonly nameBytes: number;
  readonly kind: SftpEntryKind;
}

interface ParsedNamePacket {
  readonly type: "name";
  readonly requestId: number;
  readonly entries: ReadonlyArray<ParsedNameEntry>;
}

interface ParsedVersionPacket {
  readonly type: "version";
  readonly version: number;
}

interface ParsedAttrsPacket {
  readonly type: "attrs";
  readonly requestId: number;
  readonly kind: SftpEntryKind;
}

type ParsedPacket =
  | ParsedVersionPacket
  | ParsedStatusPacket
  | ParsedHandlePacket
  | ParsedNamePacket
  | ParsedAttrsPacket;

function parsePacket(packet: Buffer, maxEntryNameBytes: number): ParsedPacket {
  const reader = new PacketReader(packet);
  const type = reader.readUInt8();
  switch (type) {
    case SSH_FXP_VERSION:
      return { type: "version", version: reader.readUInt32() };
    case SSH_FXP_STATUS:
      return {
        type: "status",
        requestId: reader.readUInt32(),
        code: reader.readUInt32(),
      };
    case SSH_FXP_HANDLE: {
      const requestId = reader.readUInt32();
      const handle = Buffer.from(reader.readBytes());
      if (handle.length === 0) throw protocolError();
      return { type: "handle", requestId, handle };
    }
    case SSH_FXP_NAME: {
      const requestId = reader.readUInt32();
      const count = reader.readUInt32();
      // Each NAME entry needs at least 12 bytes (filename len + longname len + attrs flags).
      if (count > Math.floor(reader.remaining / 12)) throw protocolError();
      const entries: Array<ParsedNameEntry> = [];
      for (let index = 0; index < count; index += 1) {
        const nameRaw = reader.readBytes();
        if (nameRaw.length > maxEntryNameBytes) throw outputLimitError();
        reader.readBytes(); // longname is locale-dependent and intentionally ignored.
        const kind = readAttrsKind(reader);
        entries.push({ name: nameRaw.toString("utf8"), nameBytes: nameRaw.length, kind });
      }
      return { type: "name", requestId, entries };
    }
    case SSH_FXP_ATTRS: {
      const requestId = reader.readUInt32();
      const kind = readAttrsKind(reader);
      return { type: "attrs", requestId, kind };
    }
    default:
      throw protocolError();
  }
}

export function classifySshStderr(stderr: string): SshSftpError {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/iu.test(stderr)) {
    return makeSshSftpError("host_key_changed", 403, "SSH 主机密钥已变更，已拒绝连接。");
  }
  if (/Host key verification failed/iu.test(stderr)) {
    return makeSshSftpError("host_key_unknown", 403, "SSH 主机密钥未受信任，已拒绝连接。");
  }
  if (
    /Permission denied|No supported authentication methods|Too many authentication failures|BatchMode/iu.test(
      stderr,
    )
  ) {
    return makeSshSftpError("auth_failed", 403, "SSH 免交互认证失败。");
  }
  if (/Could not resolve hostname/iu.test(stderr)) {
    return makeSshSftpError("resolve_failed", 502, "无法解析 SSH 主机名。");
  }
  if (/subsystem request failed/iu.test(stderr)) {
    return makeSshSftpError("subsystem_unavailable", 502, "远端未启用 SFTP 子系统。");
  }
  if (
    /Connection refused|Connection timed out|No route to host|Network is unreachable|Operation timed out|connect to host/iu.test(
      stderr,
    )
  ) {
    return makeSshSftpError("connect_failed", 502, "无法连接到 SSH 主机。");
  }
  return makeSshSftpError("sftp_error", 502, "SSH SFTP 连接失败。");
}

function classifySftpStatus(code: number, stage: "realpath" | "opendir" | "readdir"): SshSftpError {
  switch (code) {
    case SSH_FX_NO_SUCH_FILE:
      return makeSshSftpError("not_found", 404, "远端路径不存在或不可访问。");
    case SSH_FX_PERMISSION_DENIED:
      return makeSshSftpError("permission_denied", 403, "无权访问该远端路径。");
    case SSH_FX_FAILURE:
      if (stage === "opendir") {
        return makeSshSftpError("not_a_directory", 409, "远端路径不是目录或无法打开。");
      }
      return makeSshSftpError("sftp_error", 502, "远端 SFTP 操作失败。");
    case SSH_FX_OP_UNSUPPORTED:
      return makeSshSftpError("unsupported", 501, "远端 SFTP 不支持该操作。");
    case SSH_FX_NO_CONNECTION:
    case SSH_FX_CONNECTION_LOST:
      return makeSshSftpError("connect_failed", 502, "SSH SFTP 连接已中断。");
    default:
      return makeSshSftpError("sftp_error", 502, "远端 SFTP 操作失败。");
  }
}

function compareEntries(left: SftpListEntry, right: SftpListEntry): number {
  const leftRank = left.kind === "directory" ? 0 : 1;
  const rightRank = right.kind === "directory" ? 0 : 1;
  if (leftRank !== rightRank) return leftRank - rightRank;
  const byLocale = left.name.localeCompare(right.name, "en", { numeric: true });
  if (byLocale !== 0) return byLocale;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

class PacketBuffer {
  private chunks: Array<Buffer> = [];
  private bufferedBytes = 0;

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
  }

  private peekLength(): number | null {
    if (this.bufferedBytes < 4) return null;
    if (this.chunks[0]!.length >= 4) {
      return this.chunks[0]!.readUInt32BE(0);
    }
    const header = Buffer.allocUnsafe(4);
    let copied = 0;
    for (const chunk of this.chunks) {
      const take = Math.min(4 - copied, chunk.length);
      chunk.copy(header, copied, 0, take);
      copied += take;
      if (copied === 4) break;
    }
    return header.readUInt32BE(0);
  }

  take(maxPacketBytes: number): Buffer | null {
    const length = this.peekLength();
    if (length === null) return null;
    if (length === 0 || length > maxPacketBytes) {
      throw outputLimitError();
    }
    const totalNeeded = 4 + length;
    if (this.bufferedBytes < totalNeeded) return null;

    const merged = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const packet = Buffer.from(merged.subarray(4, totalNeeded));
    const rest = merged.subarray(totalNeeded);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.bufferedBytes = rest.length;
    return packet;
  }
}

export function listOverSftp(options: SftpListOptions): Promise<SftpListResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SFTP_TIMEOUT_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxPacketBytes = options.maxPacketBytes ?? DEFAULT_MAX_PACKET_BYTES;
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
  const maxEntryNameBytes = options.maxEntryNameBytes ?? DEFAULT_MAX_ENTRY_NAME_BYTES;
  const maxTotalNameBytes = options.maxTotalNameBytes ?? DEFAULT_MAX_TOTAL_NAME_BYTES;

  if (options.signal?.aborted) {
    return Promise.reject(makeSshSftpError("aborted", 499, "请求已取消。"));
  }

  return new Promise<SftpListResult>((resolve, reject) => {
    let settled = false;
    let totalStdoutBytes = 0;
    let stderrBytes = 0;
    const stderrChunks: Array<Buffer> = [];
    const packetBuffer = new PacketBuffer();
    const packetQueue: Array<Buffer> = [];
    let pendingWaiter: {
      readonly resolve: (packet: Buffer) => void;
      readonly reject: (error: Error) => void;
    } | null = null;
    let streamError: Error | null = null;
    let closed = false;
    let closeResolve: (() => void) | null = null;
    const closePromise = new Promise<void>((res) => {
      closeResolve = res;
    });
    let killTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;

    let child: NodeChildProcess.ChildProcessByStdio<
      NodeStream.Writable,
      NodeStream.Readable,
      NodeStream.Readable
    >;
    try {
      child = NodeChildProcess.spawn(options.command, [...options.args], {
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        env: options.env,
        windowsHide: true,
      });
    } catch (cause) {
      const code =
        typeof cause === "object" && cause !== null && "code" in cause
          ? String((cause as { code?: unknown }).code)
          : "";
      reject(
        code === "ENOENT"
          ? makeSshSftpError("ssh_missing", 503, "本机未找到 ssh 命令。")
          : makeSshSftpError("sftp_error", 502, "无法启动 ssh 进程。"),
      );
      return;
    }

    const terminateChild = () => {
      if (closed) return;
      try {
        child.stdin.end();
      } catch {
        // Ignore already-closed stdin.
      }
      child.kill("SIGTERM");
      if (killTimer === undefined) {
        killTimer = setTimeout(() => {
          if (!closed) {
            child.kill("SIGKILL");
          }
        }, KILL_GRACE_MS);
        killTimer.unref();
      }
    };

    const failStream = (error: Error) => {
      if (streamError === null) streamError = error;
      if (pendingWaiter !== null) {
        const waiter = pendingWaiter;
        pendingWaiter = null;
        waiter.reject(streamError);
      }
    };

    const cleanupTimers = () => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (options.signal !== undefined) {
        options.signal.removeEventListener("abort", onAbort);
      }
    };

    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      failStream(error);
      terminateChild();
      reject(error);
    };

    const finishResolve = (result: SftpListResult) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      terminateChild();
      resolve(result);
    };

    const onAbort = () => {
      finishReject(makeSshSftpError("aborted", 499, "请求已取消。"));
    };

    timeoutTimer = setTimeout(() => {
      finishReject(makeSshSftpError("timeout", 504, "SSH SFTP 请求超时。"));
    }, timeoutMs);
    timeoutTimer.unref();

    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdin.on("error", () => {
      // Remote ssh may close stdin immediately on auth/host-key failure; handled via close/stderr.
    });

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled || streamError !== null) return;
      totalStdoutBytes += chunk.length;
      if (totalStdoutBytes > maxStdoutBytes) {
        finishReject(outputLimitError());
        return;
      }
      packetBuffer.push(chunk);
      try {
        let packet = packetBuffer.take(maxPacketBytes);
        while (packet !== null) {
          if (pendingWaiter !== null) {
            const waiter = pendingWaiter;
            pendingWaiter = null;
            waiter.resolve(packet);
          } else {
            packetQueue.push(packet);
          }
          packet = packetBuffer.take(maxPacketBytes);
        }
      } catch (error) {
        finishReject(error instanceof Error ? error : protocolError());
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= maxStderrBytes) return;
      const take = Math.min(maxStderrBytes - stderrBytes, chunk.length);
      stderrChunks.push(take === chunk.length ? chunk : chunk.subarray(0, take));
      stderrBytes += take;
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      closed = true;
      closeResolve?.();
      finishReject(
        error.code === "ENOENT"
          ? makeSshSftpError("ssh_missing", 503, "本机未找到 ssh 命令。")
          : makeSshSftpError("sftp_error", 502, "无法启动 ssh 进程。"),
      );
    });

    child.on("close", () => {
      closed = true;
      closeResolve?.();
      if (streamError === null) {
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        failStream(
          stderr.trim().length > 0
            ? classifySshStderr(stderr)
            : makeSshSftpError("connect_failed", 502, "SSH SFTP 连接意外关闭。"),
        );
      }
    });

    const sendPacket = (packet: Buffer): void => {
      if (settled || closed) {
        throw makeSshSftpError("connect_failed", 502, "SSH SFTP 连接已关闭。");
      }
      child.stdin.write(packet);
    };

    const readPacket = (): Promise<Buffer> => {
      if (packetQueue.length > 0) {
        return Promise.resolve(packetQueue.shift()!);
      }
      if (streamError !== null) {
        return Promise.reject(streamError);
      }
      return new Promise<Buffer>((res, rej) => {
        pendingWaiter = { resolve: res, reject: rej };
      });
    };

    const run = async (): Promise<SftpListResult> => {
      let nextRequestId = 1;
      const allocateId = () => {
        const id = nextRequestId;
        nextRequestId += 1;
        return id;
      };

      sendPacket(framePacket(SSH_FXP_INIT, [uint32(3)]));
      const versionPacket = parsePacket(await readPacket(), maxEntryNameBytes);
      if (versionPacket.type !== "version" || versionPacket.version < 3) {
        throw protocolError();
      }

      const realpathId = allocateId();
      sendPacket(
        framePacket(SSH_FXP_REALPATH, [uint32(realpathId), encodeString(options.remotePath)]),
      );
      // REALPATH returns the entire absolute path, not a single directory entry.
      const realpathReply = parsePacket(await readPacket(), 16 * 1024);
      if (realpathReply.type === "status") {
        if (realpathReply.requestId !== realpathId) throw protocolError();
        throw classifySftpStatus(realpathReply.code, "realpath");
      }
      if (
        realpathReply.type !== "name" ||
        realpathReply.requestId !== realpathId ||
        realpathReply.entries.length === 0
      ) {
        throw protocolError();
      }
      const canonicalPath = options.canonicalizePath(realpathReply.entries[0]!.name);
      if (canonicalPath === null) throw protocolError();

      const opendirId = allocateId();
      sendPacket(framePacket(SSH_FXP_OPENDIR, [uint32(opendirId), encodeString(canonicalPath)]));
      const opendirReply = parsePacket(await readPacket(), maxEntryNameBytes);
      if (opendirReply.type === "status") {
        if (opendirReply.requestId !== opendirId) throw protocolError();
        // OpenSSH sftp-server maps ENOTDIR to SSH_FX_NO_SUCH_FILE; STAT distinguishes file vs missing path.
        if (opendirReply.code === SSH_FX_NO_SUCH_FILE) {
          const statId = allocateId();
          sendPacket(framePacket(SSH_FXP_STAT, [uint32(statId), encodeString(canonicalPath)]));
          const statReply = parsePacket(await readPacket(), maxEntryNameBytes);
          if (
            statReply.type === "attrs" &&
            statReply.requestId === statId &&
            statReply.kind !== "directory"
          ) {
            throw makeSshSftpError("not_a_directory", 409, "远端路径不是目录或无法打开。");
          }
        }
        throw classifySftpStatus(opendirReply.code, "opendir");
      }
      if (opendirReply.type !== "handle" || opendirReply.requestId !== opendirId) {
        throw protocolError();
      }
      const handle = opendirReply.handle;

      const entries: Array<SftpListEntry> = [];
      let totalNameBytes = 0;
      let truncated = false;
      let emptyRounds = 0;

      try {
        while (true) {
          const readdirId = allocateId();
          sendPacket(framePacket(SSH_FXP_READDIR, [uint32(readdirId), encodeString(handle)]));
          const readdirReply = parsePacket(await readPacket(), maxEntryNameBytes);
          if (readdirReply.type === "status") {
            if (readdirReply.requestId !== readdirId) throw protocolError();
            if (readdirReply.code === SSH_FX_EOF) break;
            throw classifySftpStatus(readdirReply.code, "readdir");
          }
          if (readdirReply.type !== "name" || readdirReply.requestId !== readdirId) {
            throw protocolError();
          }

          let addedOrSkippedReal = false;
          for (const item of readdirReply.entries) {
            if (item.name === "." || item.name === "..") continue;
            addedOrSkippedReal = true;
            if (entries.length >= maxEntries) {
              truncated = true;
              break;
            }
            if (totalNameBytes + item.nameBytes > maxTotalNameBytes) {
              truncated = true;
              break;
            }
            totalNameBytes += item.nameBytes;
            entries.push({ name: item.name, kind: item.kind });
          }
          if (truncated) break;

          if (!addedOrSkippedReal && readdirReply.entries.length === 0) {
            emptyRounds += 1;
            if (emptyRounds > MAX_EMPTY_READDIR_ROUNDS) throw protocolError();
          } else {
            emptyRounds = 0;
          }
        }
      } finally {
        if (!settled && !closed) {
          try {
            const closeId = allocateId();
            sendPacket(framePacket(SSH_FXP_CLOSE, [uint32(closeId), encodeString(handle)]));
          } catch {
            // Best-effort close.
          }
        }
      }

      entries.sort(compareEntries);
      return { path: canonicalPath, entries, truncated };
    };

    run().then(finishResolve, async (error: unknown) => {
      if (isSshSftpError(error)) {
        if (error.code === "connect_failed" || error.code === "sftp_error") {
          await Promise.race([
            closePromise,
            new Promise<void>((res) => {
              const t = setTimeout(res, 150);
              t.unref();
            }),
          ]);
          const stderr = Buffer.concat(stderrChunks).toString("utf8");
          if (stderr.trim().length > 0) {
            finishReject(classifySshStderr(stderr));
            return;
          }
        }
        finishReject(error);
        return;
      }
      finishReject(protocolError());
    });
  });
}
