// oxlint-disable effecttsgo/node-builtin-import -- Integration tests use real temp directories, symlinks, and local sftp-server.
// oxlint-disable effecttsgo/global-timers -- Abort test schedules a one-shot AbortController abort.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { afterAll, beforeAll, describe } from "vite-plus/test";

import { classifySshStderr, listOverSftp } from "./sftpClient.cn.ts";
import {
  isSshSftpError,
  buildSshSftpArgs,
  canonicalizeRemoteSftpPath,
  listRemoteDirectory,
  normalizeRemoteInputPath,
  validateSshAlias,
} from "./sshList.cn.ts";

const SFTP_SERVER_PATH = ["/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server"].find((p) =>
  NodeFS.existsSync(p),
);

const testNodeScript = (body: string) => `#!${process.execPath}\n${body}\n`;

async function writeExecutable(filePath: string, content: string): Promise<void> {
  await NodeFSP.writeFile(filePath, content, { encoding: "utf8", mode: 0o755 });
  await NodeFSP.chmod(filePath, 0o755);
}

const makeEnvLayer = (homeDir: string, env: NodeJS.ProcessEnv = {}) =>
  Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(HostProcess.Platform, "darwin"),
    Layer.succeed(HostProcess.HomeDirectory, homeDir),
    Layer.succeed(HostProcess.Environment, env),
  );

describe("alias and path validation", () => {
  it("accepts safe explicit SSH aliases and rejects injection forms", () => {
    expect(validateSshAlias("local-sftp")).toBe("local-sftp");
    expect(validateSshAlias("prod.web_01")).toBe("prod.web_01");
    expect(validateSshAlias("141")).toBe("141");

    for (const bad of [
      "",
      " ",
      " lead",
      "trail ",
      "-oProxyCommand=id",
      "-s",
      "user@alias",
      "host:22",
      "host/path",
      "host\\path",
      "dev-*",
      "host?",
      "!negated",
      "%h",
      "$HOME",
      "a b",
      "a;id",
      "a\nb",
      "a\0b",
      ".",
      "..",
      "127.0.0.1",
      "192.168.1.10",
      "::1",
      "a".repeat(129),
    ]) {
      expect(validateSshAlias(bad), `expected reject for ${JSON.stringify(bad)}`).toBeNull();
    }
  });

  it("normalizes POSIX and Windows input and canonical SFTP paths", () => {
    expect(normalizeRemoteInputPath(undefined)).toBe(".");
    expect(normalizeRemoteInputPath("/home/alice")).toBe("/home/alice");
    expect(normalizeRemoteInputPath("/home/a\\b")).toBe("/home/a\\b");
    expect(canonicalizeRemoteSftpPath("/home/a\\b")).toBe("/home/a\\b");
    expect(normalizeRemoteInputPath("/a:b\\c")).toBe("/a:b\\c");
    expect(normalizeRemoteInputPath("C:")).toBe("C:/");
    expect(normalizeRemoteInputPath("C:\\Users\\alice")).toBe("C:/Users/alice");
    expect(normalizeRemoteInputPath("")).toBeNull();
    expect(normalizeRemoteInputPath("   ")).toBeNull();
    expect(normalizeRemoteInputPath("a\0b")).toBeNull();
    expect(normalizeRemoteInputPath("a\nb")).toBeNull();
    expect(normalizeRemoteInputPath("a".repeat(4097))).toBeNull();

    expect(canonicalizeRemoteSftpPath("/")).toBe("/");
    expect(canonicalizeRemoteSftpPath("/home/alice/")).toBe("/home/alice");
    expect(canonicalizeRemoteSftpPath("/C:/")).toBe("/C:/");
    expect(canonicalizeRemoteSftpPath("/C:/Users/alice/")).toBe("/C:/Users/alice");
    expect(canonicalizeRemoteSftpPath("C:\\Users\\alice\\")).toBe("/C:/Users/alice");
    expect(canonicalizeRemoteSftpPath("C:")).toBe("/C:/");
    expect(canonicalizeRemoteSftpPath("\\\\server\\share\\dir\\")).toBe("//server/share/dir");
    expect(canonicalizeRemoteSftpPath("relative/path")).toBeNull();
    expect(canonicalizeRemoteSftpPath("")).toBeNull();
    expect(canonicalizeRemoteSftpPath("/bad\0path")).toBeNull();
  });

  it("builds non-interactive strict SSH SFTP argv without shell interpolation", () => {
    const args = buildSshSftpArgs("local-sftp", "/tmp/home/.ssh/config", 12_000);
    expect(args).toEqual([
      "-F",
      "/tmp/home/.ssh/config",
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
      "ConnectTimeout=12",
      "-o",
      "ServerAliveInterval=5",
      "-o",
      "ServerAliveCountMax=2",
      "--",
      "local-sftp",
      "sftp",
    ]);
  });
});

describe("classifySshStderr", () => {
  it("maps known OpenSSH errors to safe messages without leaking raw stderr", () => {
    const secret = "TOP_SECRET_BANNER_TOKEN_12345";
    const cases: ReadonlyArray<readonly [string, string, number]> = [
      [`REMOTE HOST IDENTIFICATION HAS CHANGED! ${secret}`, "host_key_changed", 403],
      [`Host key verification failed. ${secret}`, "host_key_unknown", 403],
      [`alice@host: Permission denied (publickey). ${secret}`, "auth_failed", 403],
      [`ssh: Could not resolve hostname foo: ${secret}`, "resolve_failed", 502],
      [`subsystem request failed on channel 0 ${secret}`, "subsystem_unavailable", 502],
      [`ssh: connect to host foo port 22: Connection refused ${secret}`, "connect_failed", 502],
      [`unexpected internal message ${secret}`, "sftp_error", 502],
    ];
    for (const [stderr, code, status] of cases) {
      const err = classifySshStderr(stderr);
      expect(err.code).toBe(code);
      expect(err.status).toBe(status);
      expect(err.message).not.toContain(secret);
    }
  });
});

describe("listRemoteDirectory with synthetic SSH config", () => {
  let rootDir = "";
  let homeDir = "";
  let remoteHome = "";
  let argsLogPath = "";
  let sftpWrapper = "";

  beforeAll(async () => {
    rootDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-cn-ssh-test-"));
    homeDir = NodePath.join(rootDir, "home");
    remoteHome = NodePath.join(rootDir, "remote-home");
    argsLogPath = NodePath.join(rootDir, "args.json");

    await NodeFSP.mkdir(NodePath.join(homeDir, ".ssh"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(homeDir, ".ssh", "config"),
      [
        "Host local-sftp",
        "  HostName 127.0.0.1",
        "  User alice",
        "",
        "Host dev-*",
        "  HostName 127.0.0.1",
        "",
        "Host *",
        "  ServerAliveInterval 30",
        "",
        "Host 127.0.0.1",
        "  User should-still-reject-ip",
      ].join("\n"),
      "utf8",
    );
    await NodeFSP.writeFile(
      NodePath.join(homeDir, ".ssh", "known_hosts"),
      "known-only.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey\n",
      "utf8",
    );

    await NodeFSP.mkdir(NodePath.join(remoteHome, "alpha-dir"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(remoteHome, "dir with 'quotes' & $HOME"), {
      recursive: true,
    });
    await NodeFSP.writeFile(
      NodePath.join(remoteHome, "dir with 'quotes' & $HOME", "inside.txt"),
      "ok",
      "utf8",
    );
    await NodeFSP.writeFile(NodePath.join(remoteHome, "beta.txt"), "hello", "utf8");
    if (SFTP_SERVER_PATH) {
      await NodeFSP.symlink(
        NodePath.join(remoteHome, "beta.txt"),
        NodePath.join(remoteHome, "link-to-beta"),
      );
      await NodeFSP.symlink(
        NodePath.join(remoteHome, "does-not-exist"),
        NodePath.join(remoteHome, "broken-link"),
      );
    }

    await NodeFSP.mkdir(NodePath.join(remoteHome, "many"), { recursive: true });
    for (let i = 0; i < 5; i += 1) {
      await NodeFSP.writeFile(NodePath.join(remoteHome, "many", `file-${i}.txt`), "x", "utf8");
    }

    sftpWrapper = NodePath.join(rootDir, "fake-ssh-sftp");
    await writeExecutable(
      sftpWrapper,
      testNodeScript(`
        const fs = require("node:fs");
        const cp = require("node:child_process");
        const args = process.argv.slice(2);
        fs.writeFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(args));
        const sftpServer = ${JSON.stringify(SFTP_SERVER_PATH ?? "")};
        if (!sftpServer) { process.exit(127); }
        const child = cp.spawn(sftpServer, ["-d", ${JSON.stringify(remoteHome)}], {
          stdio: ["pipe", "pipe", "pipe"],
        });
        process.stdin.pipe(child.stdin);
        child.stdout.pipe(process.stdout);
        child.stderr.pipe(process.stderr);
        child.on("close", (code) => process.exit(code ?? 0));
        process.on("SIGTERM", () => child.kill("SIGTERM"));
      `),
    );
  });

  afterAll(async () => {
    if (rootDir) {
      await NodeFSP.rm(rootDir, { recursive: true, force: true });
    }
  });

  it.effect(
    "rejects unconfigured, wildcard, known_hosts-only, and bare IP aliases before spawning",
    () =>
      Effect.gen(function* () {
        const neverRun = NodePath.join(rootDir, "does-not-exist-ssh");
        for (const [alias, expectedStatus, expectedCode] of [
          ["dev-1", 403, "alias_not_allowed"],
          ["unlisted.example", 403, "alias_not_allowed"],
          ["known-only.example", 403, "alias_not_allowed"],
          ["127.0.0.1", 400, "invalid_input"],
          ["-oProxyCommand=id", 400, "invalid_input"],
        ] as const) {
          const exit = yield* Effect.exit(
            listRemoteDirectory({ alias }, { homeDir, sshCommand: neverRun }),
          );
          expect(Exit.isFailure(exit)).toBe(true);
          const failure = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
          expect(failure && "error" in failure ? failure.error : undefined).toMatchObject({
            status: expectedStatus,
            code: expectedCode,
          });
        }
      }).pipe(Effect.provide(makeEnvLayer(homeDir))),
  );

  it.effect.skipIf(!SFTP_SERVER_PATH)(
    "lists home and special-character subdirectories through real local sftp-server",
    () =>
      Effect.gen(function* () {
        const homeListing = yield* listRemoteDirectory(
          { alias: "local-sftp" },
          { homeDir, sshCommand: sftpWrapper },
        );
        const realRemoteHome = yield* Effect.promise(() => NodeFSP.realpath(remoteHome));
        expect(homeListing.path).toBe(realRemoteHome);
        expect(homeListing.truncated).toBe(false);
        expect(homeListing.entries).toEqual([
          { name: "alpha-dir", kind: "directory" },
          { name: "dir with 'quotes' & $HOME", kind: "directory" },
          { name: "many", kind: "directory" },
          { name: "beta.txt", kind: "file" },
          { name: "broken-link", kind: "link" },
          { name: "link-to-beta", kind: "link" },
        ]);

        const recordedArgs = JSON.parse(
          yield* Effect.promise(() => NodeFSP.readFile(argsLogPath, "utf8")),
        ) as Array<string>;
        expect(recordedArgs).toContain("-s");
        expect(recordedArgs).toContain("BatchMode=yes");
        expect(recordedArgs).toContain("StrictHostKeyChecking=yes");
        expect(recordedArgs.slice(-3)).toEqual(["--", "local-sftp", "sftp"]);

        const specialPath = NodePath.join(realRemoteHome, "dir with 'quotes' & $HOME");
        const specialListing = yield* listRemoteDirectory(
          { alias: "local-sftp", path: specialPath },
          { homeDir, sshCommand: sftpWrapper },
        );
        expect(specialListing).toEqual({
          path: specialPath,
          entries: [{ name: "inside.txt", kind: "file" }],
          truncated: false,
        });

        // Verify path was never passed in ssh argv.
        const argsAfterSpecial = JSON.parse(
          yield* Effect.promise(() => NodeFSP.readFile(argsLogPath, "utf8")),
        ) as Array<string>;
        expect(argsAfterSpecial.join(" ")).not.toContain("quotes");

        const exactLimit = yield* listRemoteDirectory(
          { alias: "local-sftp", path: NodePath.join(realRemoteHome, "many") },
          { homeDir, sshCommand: sftpWrapper, maxEntries: 5 },
        );
        expect(exactLimit.entries).toHaveLength(5);
        expect(exactLimit.truncated).toBe(false);

        const truncatedLimit = yield* listRemoteDirectory(
          { alias: "local-sftp", path: NodePath.join(realRemoteHome, "many") },
          { homeDir, sshCommand: sftpWrapper, maxEntries: 3 },
        );
        expect(truncatedLimit.entries).toHaveLength(3);
        expect(truncatedLimit.truncated).toBe(true);

        const truncatedBytes = yield* listRemoteDirectory(
          { alias: "local-sftp", path: NodePath.join(realRemoteHome, "many") },
          { homeDir, sshCommand: sftpWrapper, maxTotalNameBytes: 20 },
        );
        expect(truncatedBytes.truncated).toBe(true);
        expect(truncatedBytes.entries.length).toBeLessThan(5);

        const missingExit = yield* Effect.exit(
          listRemoteDirectory(
            { alias: "local-sftp", path: NodePath.join(realRemoteHome, "no-such-dir") },
            { homeDir, sshCommand: sftpWrapper },
          ),
        );
        expect(Exit.isFailure(missingExit)).toBe(true);
        const missingErr = Exit.isFailure(missingExit) ? missingExit.cause.reasons[0] : undefined;
        expect(missingErr && "error" in missingErr ? missingErr.error : undefined).toMatchObject({
          code: "not_found",
          status: 404,
        });

        const fileExit = yield* Effect.exit(
          listRemoteDirectory(
            { alias: "local-sftp", path: NodePath.join(realRemoteHome, "beta.txt") },
            { homeDir, sshCommand: sftpWrapper },
          ),
        );
        expect(Exit.isFailure(fileExit)).toBe(true);
        const fileErr = Exit.isFailure(fileExit) ? fileExit.cause.reasons[0] : undefined;
        expect(fileErr && "error" in fileErr ? fileErr.error : undefined).toMatchObject({
          code: "not_a_directory",
          status: 409,
        });
      }).pipe(Effect.provide(makeEnvLayer(homeDir))),
  );

  it("supports Windows drive paths, timeouts, aborts, stderr redaction, and malformed packets", async () => {
    const winStub = NodePath.join(rootDir, "win-sftp-stub");
    await writeExecutable(
      winStub,
      testNodeScript(`
        const writePacket = (type, payload) => {
          const buf = Buffer.alloc(5 + payload.length);
          buf.writeUInt32BE(1 + payload.length, 0);
          buf.writeUInt8(type, 4);
          payload.copy(buf, 5);
          process.stdout.write(buf);
        };
        const encStr = (s) => {
          const b = Buffer.from(s, "utf8");
          const out = Buffer.alloc(4 + b.length);
          out.writeUInt32BE(b.length, 0);
          b.copy(out, 4);
          return out;
        };
        const u32 = (n) => {
          const b = Buffer.alloc(4);
          b.writeUInt32BE(n, 0);
          return b;
        };
        let buf = Buffer.alloc(0);
        process.stdin.on("data", (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          while (buf.length >= 4) {
            const len = buf.readUInt32BE(0);
            if (buf.length < 4 + len) break;
            const pkt = buf.subarray(4, 4 + len);
            buf = buf.subarray(4 + len);
            const type = pkt.readUInt8(0);
            if (type === 1) {
              writePacket(2, u32(3));
            } else if (type === 16) {
              const id = pkt.readUInt32BE(1);
              writePacket(104, Buffer.concat([
                u32(id), u32(1), encStr("C:\\\\Users\\\\alice\\\\proj\\\\"), encStr(""), u32(0),
              ]));
            } else if (type === 11) {
              const id = pkt.readUInt32BE(1);
              writePacket(102, Buffer.concat([u32(id), encStr("h1")]));
            } else if (type === 12) {
              const id = pkt.readUInt32BE(1);
              if (!global.sent) {
                global.sent = true;
                writePacket(104, Buffer.concat([
                  u32(id), u32(2),
                  encStr("src"), encStr("drwxr-xr-x"), u32(4), u32(0o040755),
                  encStr("README.md"), encStr("-rw-r--r--"), u32(4), u32(0o100644),
                ]));
              } else {
                writePacket(101, Buffer.concat([u32(id), u32(1), encStr("eof"), encStr("")]));
              }
            } else if (type === 4) {
              const id = pkt.readUInt32BE(1);
              writePacket(101, Buffer.concat([u32(id), u32(0), encStr("ok"), encStr("")]));
              process.exit(0);
            }
          }
        });
      `),
    );

    const winResult = await listOverSftp({
      command: process.execPath,
      args: [winStub],
      remotePath: "C:/Users/alice/proj",
      canonicalizePath: canonicalizeRemoteSftpPath,
    });
    expect(winResult).toEqual({
      path: "/C:/Users/alice/proj",
      entries: [
        { name: "src", kind: "directory" },
        { name: "README.md", kind: "file" },
      ],
      truncated: false,
    });

    const hangStub = NodePath.join(rootDir, "hang-stub");
    await writeExecutable(hangStub, testNodeScript("setInterval(() => {}, 10000);"));
    await expect(
      listOverSftp({
        command: process.execPath,
        args: [hangStub],
        remotePath: ".",
        canonicalizePath: canonicalizeRemoteSftpPath,
        timeoutMs: 120,
      }),
    ).rejects.toMatchObject({ code: "timeout", status: 504 });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 80);
    await expect(
      listOverSftp({
        command: process.execPath,
        args: [hangStub],
        remotePath: ".",
        canonicalizePath: canonicalizeRemoteSftpPath,
        timeoutMs: 5_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "aborted", status: 499 });
    clearTimeout(timer);

    const stderrStub = NodePath.join(rootDir, "stderr-stub");
    await writeExecutable(
      stderrStub,
      testNodeScript(`
        process.stderr.write("Host key verification failed.\\nSECRET_LEAK_XYZ\\n");
        process.exit(255);
      `),
    );
    await expect(
      listOverSftp({
        command: process.execPath,
        args: [stderrStub],
        remotePath: ".",
        canonicalizePath: canonicalizeRemoteSftpPath,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        isSshSftpError(error) &&
        error.code === "host_key_unknown" &&
        error.status === 403 &&
        !error.message.includes("SECRET_LEAK_XYZ")
      );
    });

    const badPacketStub = NodePath.join(rootDir, "bad-packet-stub");
    await writeExecutable(
      badPacketStub,
      testNodeScript(`
        const b = Buffer.alloc(4);
        b.writeUInt32BE(99999999, 0);
        process.stdout.write(b);
      `),
    );
    await expect(
      listOverSftp({
        command: process.execPath,
        args: [badPacketStub],
        remotePath: ".",
        canonicalizePath: canonicalizeRemoteSftpPath,
        maxPacketBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "output_limit", status: 502 });

    const partialCloseStub = NodePath.join(rootDir, "partial-close-stub");
    await writeExecutable(
      partialCloseStub,
      testNodeScript(`
        const b = Buffer.alloc(9);
        b.writeUInt32BE(5, 0);
        b.writeUInt8(2, 4);
        b.writeUInt32BE(3, 5);
        process.stdout.write(b);
        process.exit(0);
      `),
    );
    await expect(
      listOverSftp({
        command: process.execPath,
        args: [partialCloseStub],
        remotePath: ".",
        canonicalizePath: canonicalizeRemoteSftpPath,
        timeoutMs: 2_000,
      }),
    ).rejects.toMatchObject({ code: "connect_failed", status: 502 });

    await expect(
      listOverSftp({
        command: NodePath.join(rootDir, "missing-ssh-bin"),
        args: [],
        remotePath: ".",
        canonicalizePath: canonicalizeRemoteSftpPath,
      }),
    ).rejects.toMatchObject({ code: "ssh_missing", status: 503 });
  });
});
