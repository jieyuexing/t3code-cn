import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthStandardClientScopes,
  AuthTerminalReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { beforeEach, vi } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import { dockerStatusRouteLayer } from "./dockerStatusHttp.cn.ts";

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "docker-status-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const run = vi.fn<ProcessRunner.ProcessRunner["Service"]["run"]>();
beforeEach(() => {
  run.mockReset();
  run.mockImplementation(() => Effect.die("Unexpected subprocess"));
});

const fixture = Effect.fnUntraced(function* (
  platform: NodeJS.Platform,
  scopes: ReadonlyArray<AuthEnvironmentScope> | null = AuthStandardClientScopes,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const clock = yield* Clock.Clock;
  const session =
    scopes === null
      ? undefined
      : yield* Effect.flatMap(SessionStore.SessionStore, (sessions) =>
          sessions.issue({ scopes, method: "bearer-access-token" }),
        );
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        dockerStatusRouteLayer.pipe(
          Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, { run })),
          Layer.provide(Layer.succeed(HostProcess.Platform, platform)),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, "/Users/test")),
          Layer.provide(
            Layer.succeed(HostProcess.Environment, {
              PATH: "/usr/bin",
              SystemRoot: "C:\\Windows",
              DOCKER_CONTEXT: "remote",
              DOCKER_HOST: "ssh://remote.example",
            }),
          ),
          Layer.provideMerge(Layer.succeed(Clock.Clock, clock)),
          Layer.provideMerge(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        ),
        { disableLogger: true },
      ),
    ),
    ({ dispose }) => Effect.promise(dispose),
  );
  return (body?: string) =>
    Effect.promise(() =>
      handler(
        new Request("https://environment.test/api/cn/docker/ps", {
          method: "POST",
          ...(session === undefined
            ? {}
            : { headers: { authorization: `Bearer ${session.token}` } }),
          ...(body === undefined ? {} : { body }),
        }),
      ),
    );
});

const result = (stdout: string | Buffer, code = 0, stderr = "") =>
  run.mockImplementationOnce((command) =>
    Effect.sync(() => {
      command.onStdoutChunk?.(Buffer.from(stdout));
      return {
        code: ChildProcessSpawner.ExitCode(code),
        stdout: stdout.toString(),
        stderr,
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      };
    }),
  );

const row = '{"Names":"db","Image":"postgres:16","Status":"Up 1 hour","Command":"private"}';

const readJson = (response: Response) => Effect.promise(() => response.json());

it.layer(authLayer)("POST /api/cn/docker/ps", (it) => {
  it.effect(
    "拒绝匿名和只读会话，且从不执行命令",
    Effect.fnUntraced(function* () {
      const unauthorized = yield* (yield* fixture("linux", null))();
      const forbidden = yield* (yield* fixture("linux", [AuthTerminalReadScope]))();
      expect(unauthorized.status).toBe(401);
      expect(forbidden.status).toBe(403);
      expect(unauthorized.headers.get("cache-control")).toBe("no-store");
      expect(forbidden.headers.get("cache-control")).toBe("no-store");
      expect(run).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    "只执行固定的本机命令，每次重新查询，仅返回三个字段",
    Effect.fnUntraced(function* () {
      const request = yield* fixture("linux");
      result(row + "\n");
      const response = yield* request('{"args":["--host","ssh://remote.example"]}');
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(yield* readJson(response)).toEqual({
        status: "ok",
        source: "local",
        containers: [{ name: "db", image: "postgres:16", status: "Up 1 hour" }],
      });
      expect(run).toHaveBeenCalledWith({
        command: "/usr/bin/env",
        args: [
          "-i",
          "LC_ALL=C",
          "PATH=/usr/bin",
          "docker",
          "--config",
          "/var/empty",
          "--host",
          "unix:///var/run/docker.sock",
          "ps",
          "--format",
          "{{json .}}",
        ],
        maxOutputBytes: 256 * 1024,
        timeout: "4 seconds",
      });

      result("");
      expect(yield* readJson(yield* request())).toEqual({
        status: "ok",
        source: "local",
        containers: [],
      });
      expect(run).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect.each([
    { status: "missing", code: 127 },
    { status: "denied", code: 1, stderr: "permission denied at private path" },
    { status: "unavailable", code: 1, stderr: "Cannot connect to the daemon" },
    { status: "invalid", stdout: row + '\n{"Names":42}' },
    { status: "error", code: 1, stderr: "private error text" },
  ])(
    "只返回归类后的 $status 状态",
    Effect.fnUntraced(function* ({ status, stdout, code, stderr }) {
      result(stdout ?? "", code, stderr);
      const response = yield* (yield* fixture("linux"))();
      expect(yield* readJson(response)).toEqual({ status, source: "local", containers: [] });
    }),
  );

  it.effect(
    "区分命令超时和输出超限",
    Effect.fnUntraced(function* () {
      const request = yield* fixture("linux");
      run.mockReturnValueOnce(
        Effect.fail(
          new ProcessRunner.ProcessTimeoutError({
            command: "private",
            argumentCount: 0,
            timeoutMs: 1,
          }),
        ),
      );
      expect(yield* readJson(yield* request())).toEqual({
        status: "timeout",
        source: "local",
        containers: [],
      });
      run.mockReturnValueOnce(
        Effect.fail(
          new ProcessRunner.ProcessOutputLimitError({
            command: "private",
            argumentCount: 0,
            stream: "stdout",
            maxBytes: 1,
            observedBytes: 2,
          }),
        ),
      );
      expect(yield* readJson(yield* request())).toEqual({
        status: "invalid",
        source: "local",
        containers: [],
      });
    }),
  );

  it.effect(
    "优先查询 Docker Desktop 的用户套接字，服务不可达时尝试系统套接字",
    Effect.fnUntraced(function* () {
      result("", 1, "connection refused");
      result(row);
      const response = yield* (yield* fixture("darwin"))();
      expect(yield* readJson(response)).toMatchObject({ status: "ok", source: "local" });
      expect(run.mock.calls.map(([command]) => command.args[7])).toEqual([
        "unix:///Users/test/.docker/run/docker.sock",
        "unix:///var/run/docker.sock",
      ]);
    }),
  );

  it.effect(
    "区分 WSL 缺少超时工具与找不到 Docker CLI",
    Effect.fnUntraced(function* () {
      const request = yield* fixture("win32");
      const running = "* Ubuntu    Running         2\r\n";
      result(running);
      result("", 127, "/usr/bin/env: '/usr/bin/timeout': No such file or directory");
      expect(yield* readJson(yield* request())).toMatchObject({ status: "error", source: "wsl" });
      result(running);
      result(
        "",
        127,
        "/usr/bin/timeout: failed to run command 'docker': No such file or directory",
      );
      expect(yield* readJson(yield* request())).toMatchObject({ status: "missing", source: "wsl" });
    }),
  );

  it.effect(
    "默认 WSL 发行版未运行时仅查列表",
    Effect.fnUntraced(function* () {
      result("  NAME            STATE    VERSION\r\n  Other           Running  2\r\n");
      const response = yield* (yield* fixture("win32"))();
      expect(yield* readJson(response)).toEqual({
        status: "unavailable",
        source: "wsl",
        containers: [],
      });
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]?.[0].args).toEqual(["--list", "--running", "--verbose"]);
    }),
  );

  it.effect(
    "识别 UTF-16LE 的默认 WSL 发行版并使用固定 Linux 套接字",
    Effect.fnUntraced(function* () {
      result(
        Buffer.from(
          "  NAME            STATE    VERSION\r\n* Ubuntu          Running  2\r\n",
          "utf16le",
        ),
      );
      result(row + "\n");
      const response = yield* (yield* fixture("win32"))();
      expect(yield* readJson(response)).toEqual({
        status: "ok",
        source: "wsl",
        containers: [{ name: "db", image: "postgres:16", status: "Up 1 hour" }],
      });
      expect(run.mock.calls[1]?.[0]).toMatchObject({
        command: "C:\\Windows\\System32\\wsl.exe",
        args: [
          "--distribution",
          "Ubuntu",
          "--exec",
          "/usr/bin/env",
          "-i",
          "LC_ALL=C",
          expect.stringMatching(/^PATH=/),
          "/usr/bin/timeout",
          "--kill-after=1s",
          "3s",
          "docker",
          "--config",
          "/var/empty",
          "--host",
          "unix:///var/run/docker.sock",
          "ps",
          "--format",
          "{{json .}}",
        ],
        timeout: "5 seconds",
      });
    }),
  );
});
