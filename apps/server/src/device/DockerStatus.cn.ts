import type { DockerStatus } from "@t3tools/contracts/dockerStatus.cn";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";

import * as ProcessRunner from "../processRunner.ts";

const MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_SOCKET = "/var/run/docker.sock";
const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

export class DockerStatusReader extends Context.Service<
  DockerStatusReader,
  { readonly list: Effect.Effect<DockerStatus> }
>()("t3/device/DockerStatus.cn/DockerStatusReader") {}

function dockerArgs(socket: string): ReadonlyArray<string> {
  // 独立配置路径避免读取用户的 Docker 登录信息和 context。
  return ["--config", "/var/empty", "--host", `unix://${socket}`, "ps", "--format", "{{json .}}"];
}

function decodeWslList(bytes: Buffer): string {
  // wsl.exe 列表可能用 UTF-16LE，有的版本省略 BOM。
  const encoding =
    bytes[1] === 0 || (bytes[0] === 0xff && bytes[1] === 0xfe) ? "utf-16le" : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}

function failed(
  source: DockerStatus["source"],
  status: Exclude<DockerStatus["status"], "ok">,
): DockerStatus {
  return { source, status, containers: [] };
}

function dockerResult(
  source: DockerStatus["source"],
  result: ProcessRunner.ProcessRunOutput,
): DockerStatus {
  const { code, stdout, stderr, stdoutInvalidUtf8 } = result;
  if (code !== 0) {
    if (source === "wsl" && (code === 124 || code === 137)) return failed(source, "timeout");
    if (code === 127) {
      if (source === "wsl" && !/\bdocker\b/i.test(stderr)) return failed(source, "error");
      return failed(source, "missing");
    }
    if (
      code === 126 ||
      /permission denied|access is denied|operation not permitted|authorization denied/i.test(
        stderr,
      )
    ) {
      return failed(source, "denied");
    }
    if (
      /cannot connect|failed to connect|connection refused|no such file or directory/i.test(stderr)
    ) {
      return failed(source, "unavailable");
    }
    return failed(source, "error");
  }

  if (stdoutInvalidUtf8) return failed(source, "invalid");
  const output = stdout.trim();
  const containers: Array<DockerStatus["containers"][number]> = [];
  try {
    for (const line of output === "" ? [] : output.split(/\r?\n/)) {
      const row: unknown = JSON.parse(line);
      if (
        typeof row !== "object" ||
        row === null ||
        !("Names" in row) ||
        typeof row.Names !== "string" ||
        !("Image" in row) ||
        typeof row.Image !== "string" ||
        !("Status" in row) ||
        typeof row.Status !== "string"
      ) {
        return failed(source, "invalid");
      }
      containers.push({ name: row.Names, image: row.Image, status: row.Status });
    }
  } catch {
    return failed(source, "invalid");
  }
  return { source, status: "ok", containers };
}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const source = platform === "win32" ? "wsl" : "local";
  const run = (input: ProcessRunner.ProcessRunInput) =>
    runner.run({ ...input, maxOutputBytes: MAX_OUTPUT_BYTES });
  const path =
    env.PATH?.split(":")
      .filter((directory) => directory.startsWith("/"))
      .join(":") || SYSTEM_PATH;
  const dockerPath =
    platform === "darwin" ? `${path}:${home}/.docker/bin:/opt/homebrew/bin:${SYSTEM_PATH}` : path;
  const listLocal = (socket: string) =>
    run({
      command: "/usr/bin/env",
      args: ["-i", "LC_ALL=C", `PATH=${dockerPath}`, "docker", ...dockerArgs(socket)],
      timeout: "4 seconds",
    }).pipe(Effect.map((result) => dockerResult("local", result)));

  const list = Effect.fn("DockerStatusReader.list")(
    function* () {
      if (platform === "win32") {
        const wsl = `${env.SystemRoot ?? "C:\\Windows"}\\System32\\wsl.exe`;
        const raw: Array<Uint8Array> = [];
        const running = yield* run({
          command: wsl,
          args: ["--list", "--running", "--verbose"],
          timeout: "2 seconds",
          onStdoutChunk: (chunk) => raw.push(chunk),
        });
        if (running.code !== 0) return failed("wsl", "unavailable");

        // --running 先按状态过滤，星号标出默认发行版。
        const distro = decodeWslList(Buffer.concat(raw)).match(
          /^\* ([\p{L}\p{N}][\p{L}\p{N}_. -]*?) {4,}\S+ +[12] *\r?$/mu,
        )?.[1];
        if (!distro) return failed("wsl", "unavailable");

        return dockerResult(
          "wsl",
          yield* run({
            command: wsl,
            args: [
              "--distribution",
              distro,
              "--exec",
              "/usr/bin/env",
              "-i",
              "LC_ALL=C",
              `PATH=${SYSTEM_PATH}`,
              "/usr/bin/timeout",
              "--kill-after=1s",
              "3s",
              "docker",
              ...dockerArgs(DEFAULT_SOCKET),
            ],
            timeout: "5 seconds",
          }),
        );
      }

      if (platform === "darwin") {
        const desktop = yield* listLocal(`${home}/.docker/run/docker.sock`);
        if (desktop.status !== "unavailable") return desktop;
      } else if (platform !== "linux") {
        return failed("local", "unavailable");
      }
      return yield* listLocal(DEFAULT_SOCKET);
    },
    Effect.catchTags({
      ProcessTimeoutError: () => Effect.succeed(failed(source, "timeout")),
      ProcessOutputLimitError: () => Effect.succeed(failed(source, "invalid")),
      ProcessSpawnError: ({ cause }) => {
        const reason = PlatformError.isPlatformError(cause) ? cause.reason._tag : undefined;
        if (reason === "NotFound") return Effect.succeed(failed(source, "missing"));
        if (reason === "PermissionDenied") return Effect.succeed(failed(source, "denied"));
        return Effect.succeed(failed(source, "error"));
      },
      ProcessReadError: () => Effect.succeed(failed(source, "error")),
      ProcessStdinError: () => Effect.succeed(failed(source, "error")),
    }),
  );
  return DockerStatusReader.of({ list: list() });
});

export const layer = Layer.effect(DockerStatusReader, make);
