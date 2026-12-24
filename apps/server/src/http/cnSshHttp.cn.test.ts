// oxlint-disable effecttsgo/node-builtin-import -- Route tests use temp SSH config and local sftp-server.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import { afterAll, beforeAll } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { CN_SSH_LIST_PATH, MAX_SSH_LIST_BODY_BYTES, makeCnSshRouteLayer } from "./cnSshHttp.cn.ts";

const SFTP_SERVER_PATH = ["/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server"].find((p) =>
  NodeFS.existsSync(p),
);

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cn-ssh-http-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

let rootDir = "";
let homeDir = "";
let remoteHome = "";
let sftpWrapper = "";
let stderrWrapper = "";

beforeAll(async () => {
  rootDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-cn-ssh-http-"));
  homeDir = NodePath.join(rootDir, "home");
  remoteHome = NodePath.join(rootDir, "remote");

  await NodeFSP.mkdir(NodePath.join(homeDir, ".ssh"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(homeDir, ".ssh", "config"),
    ["Host local-sftp", "  HostName 127.0.0.1", "Host secret-fail", "  HostName 127.0.0.1"].join(
      "\n",
    ),
    "utf8",
  );
  await NodeFSP.mkdir(NodePath.join(remoteHome, "docs"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(remoteHome, "notes.md"), "hi", "utf8");

  sftpWrapper = NodePath.join(rootDir, "sftp-wrapper");
  await NodeFSP.writeFile(
    sftpWrapper,
    `#!${process.execPath}
const cp = require("node:child_process");
const sftpServer = ${JSON.stringify(SFTP_SERVER_PATH ?? "")};
const child = cp.spawn(sftpServer, ["-d", ${JSON.stringify(remoteHome)}], { stdio: ["pipe", "pipe", "pipe"] });
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on("close", (code) => process.exit(code ?? 0));
process.on("SIGTERM", () => child.kill("SIGTERM"));
`,
    { encoding: "utf8", mode: 0o755 },
  );
  await NodeFSP.chmod(sftpWrapper, 0o755);

  stderrWrapper = NodePath.join(rootDir, "stderr-wrapper");
  await NodeFSP.writeFile(
    stderrWrapper,
    `#!${process.execPath}
process.stderr.write("Permission denied (publickey).\\nSUPER_SECRET_STDERR_LINE\\n");
process.exit(255);
`,
    { encoding: "utf8", mode: 0o755 },
  );
  await NodeFSP.chmod(stderrWrapper, 0o755);
});

afterAll(async () => {
  if (rootDir) {
    await NodeFSP.rm(rootDir, { recursive: true, force: true });
  }
});

const fixture = Effect.fnUntraced(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope> | null = AuthStandardClientScopes,
  sshCommand: string = sftpWrapper,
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
        makeCnSshRouteLayer({ homeDir, sshCommand }).pipe(
          Layer.provide(Layer.succeed(HostProcess.Platform, "darwin")),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, homeDir)),
          Layer.provide(Layer.succeed(HostProcess.Environment, {})),
          Layer.provideMerge(Layer.succeed(Clock.Clock, clock)),
          Layer.provideMerge(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
          Layer.provideMerge(NodeServices.layer),
        ),
        { disableLogger: true },
      ),
    ),
    ({ dispose }) => Effect.promise(dispose),
  );
  return (body: unknown) =>
    Effect.promise(() =>
      handler(
        new Request(`https://environment.test${CN_SSH_LIST_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(session === undefined ? {} : { authorization: `Bearer ${session.token}` }),
          },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
      ),
    );
});

const readJson = (response: Response) => Effect.promise(() => response.json());

it.layer(authLayer)("POST /api/cn/ssh/list", (it) => {
  it.effect(
    "拒绝匿名和仅 terminal:read 的会话",
    Effect.fnUntraced(function* () {
      const neverRun = NodePath.join(rootDir, "never-run-ssh");
      const unauthorized = yield* (yield* fixture(null, neverRun))({ alias: "local-sftp" });
      const forbidden = yield* (yield* fixture([AuthTerminalReadScope], neverRun))({
        alias: "local-sftp",
      });
      expect(unauthorized.status).toBe(401);
      expect(forbidden.status).toBe(403);
      expect(unauthorized.headers.get("cache-control")).toBe("no-store");
      expect(forbidden.headers.get("cache-control")).toBe("no-store");
    }),
  );

  it.effect(
    "校验请求体字段、大小和主机别名白名单",
    Effect.fnUntraced(function* () {
      const call = yield* fixture([AuthTerminalOperateScope], NodePath.join(rootDir, "never-run"));
      for (const badBody of [
        "{bad json",
        [],
        { alias: "local-sftp", extra: 1 },
        { alias: 123 },
        { alias: "local-sftp", path: null },
        { alias: "local-sftp", path: 42 },
        { alias: "-oProxyCommand=id" },
        { alias: "a".repeat(MAX_SSH_LIST_BODY_BYTES + 10) },
      ]) {
        const res = yield* call(badBody);
        expect(res.status).toBe(400);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(yield* readJson(res)).toEqual({ error: expect.any(String) });
      }

      const unlisted = yield* call({ alias: "unlisted-host" });
      expect(unlisted.status).toBe(403);
      expect(unlisted.headers.get("cache-control")).toBe("no-store");
      expect(yield* readJson(unlisted)).toEqual({ error: expect.any(String) });
    }),
  );

  // This fixture launches a POSIX shebang script in place of ssh.
  it.effect.skipIf(NodePath.sep === "\\")(
    "失败时不泄漏原始 stderr",
    Effect.fnUntraced(function* () {
      const call = yield* fixture([AuthTerminalOperateScope], stderrWrapper);
      const res = yield* call({ alias: "secret-fail" });
      expect(res.status).toBe(403);
      const body = (yield* readJson(res)) as { error: string };
      expect(body.error).not.toContain("SUPER_SECRET_STDERR_LINE");
    }),
  );

  it.effect.skipIf(!SFTP_SERVER_PATH)(
    "具备 terminal:operate 时返回规范绝对 SFTP 路径和目录项",
    Effect.fnUntraced(function* () {
      const call = yield* fixture([AuthTerminalOperateScope], sftpWrapper);
      const realRemoteHome = yield* Effect.promise(() => NodeFSP.realpath(remoteHome));

      const homeRes = yield* call({ alias: "local-sftp" });
      expect(homeRes.status).toBe(200);
      expect(homeRes.headers.get("cache-control")).toBe("no-store");
      expect(yield* readJson(homeRes)).toEqual({
        path: realRemoteHome,
        entries: [
          { name: "docs", kind: "directory" },
          { name: "notes.md", kind: "file" },
        ],
        truncated: false,
      });

      const subRes = yield* call({
        alias: "local-sftp",
        path: NodePath.join(realRemoteHome, "docs"),
      });
      expect(subRes.status).toBe(200);
      expect(yield* readJson(subRes)).toEqual({
        path: NodePath.join(realRemoteHome, "docs"),
        entries: [],
        truncated: false,
      });
    }),
  );
});
