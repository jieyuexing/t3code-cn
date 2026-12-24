import { assert, describe, it } from "@effect/vitest";
import type { DesktopShellEnvironmentSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  makeInstaller,
  needsSystemProxy,
  noProxyFromExceptions,
  parseProxyEndpoint,
  parseScutilExceptions,
  systemProxyEnvPatch,
  withSystemProxy,
} from "./DesktopSystemProxy.cn.ts";

const FIXED = "localhost,127.0.0.1,::1,.ts.net,.local";
const noSettings = () => Promise.resolve("");
const SCUTIL_OUTPUT = `<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : localhost
    3 : *.local
    4 : *.crashlytics.com
    5 : <local>
    6 : *.ts.net
    7 : corp.test
  }
  FTPPassive : 1
  HTTPEnable : 1
  HTTPPort : 2080
}
`;

const install = (
  env: NodeJS.ProcessEnv,
  resolveProxy: (url: string) => Promise<string>,
  readProxySettings: () => Promise<string> = noSettings,
) =>
  Effect.gen(function* () {
    const installer = yield* makeInstaller(resolveProxy, env, readProxySettings);
    yield* installer;
    yield* installer;
  });

describe("DesktopSystemProxy.cn", () => {
  describe("needsSystemProxy", () => {
    it("asks the OS when no proxy is configured", () => {
      assert.isTrue(needsSystemProxy({}));
      assert.isTrue(needsSystemProxy({ HTTPS_PROXY: "  ", NO_PROXY: "example.test" }));
    });

    it("leaves an explicit proxy variable of either case alone", () => {
      for (const name of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"]) {
        assert.isFalse(needsSystemProxy({ [name]: "http://proxy.example.test:8080" }));
      }
    });

    it("respects NODE_USE_ENV_PROXY=0 and a bypass-all NO_PROXY", () => {
      assert.isFalse(needsSystemProxy({ NODE_USE_ENV_PROXY: "0" }));
      assert.isFalse(needsSystemProxy({ NO_PROXY: "*" }));
      assert.isFalse(needsSystemProxy({ no_proxy: "a.test, *" }));
    });
  });

  describe("bypass list", () => {
    it("reads the ExceptionsList entries from scutil output", () => {
      assert.deepEqual(parseScutilExceptions(SCUTIL_OUTPUT), [
        "127.0.0.1",
        "192.168.0.0/16",
        "localhost",
        "*.local",
        "*.crashlytics.com",
        "<local>",
        "*.ts.net",
        "corp.test",
      ]);
      assert.deepEqual(parseScutilExceptions("<dictionary> {\n  HTTPEnable : 0\n}\n"), []);
      assert.deepEqual(parseScutilExceptions(""), []);
    });

    it("keeps hosts and IPs, turns *.x into .x, drops ranges, <local> and other wildcards", () => {
      assert.deepEqual(
        noProxyFromExceptions([
          "127.0.0.1",
          "192.168.0.0/16",
          "10.0.0.0/8",
          "localhost",
          "*.local",
          "*.crashlytics.com",
          "<local>",
          "*.ts.net",
          "192.168.*",
          "*",
          "corp.test",
          "localhost",
        ]),
        ["127.0.0.1", "localhost", ".local", ".crashlytics.com", ".ts.net", "corp.test"],
      );
    });

    it("merges system exceptions after the fixed fallback without duplicates", () => {
      const patch = systemProxyEnvPatch(
        { NO_PROXY: "mine.test" },
        "PROXY 127.0.0.1:2080",
        parseScutilExceptions(SCUTIL_OUTPUT),
      );
      assert.equal(patch?.NO_PROXY, `mine.test,${FIXED},.crashlytics.com,corp.test`);
    });
  });

  describe("parseProxyEndpoint", () => {
    it("maps PROXY and HTTPS entries to proxy URLs", () => {
      assert.equal(parseProxyEndpoint("PROXY 127.0.0.1:2080"), "http://127.0.0.1:2080");
      assert.equal(
        parseProxyEndpoint("HTTPS proxy.example.test:443"),
        "https://proxy.example.test:443",
      );
      assert.equal(parseProxyEndpoint("PROXY [::1]:8080"), "http://[::1]:8080");
    });

    it("uses only the first entry of a fallback list", () => {
      assert.equal(parseProxyEndpoint("PROXY 127.0.0.1:2080; DIRECT"), "http://127.0.0.1:2080");
      assert.isUndefined(parseProxyEndpoint("DIRECT; PROXY 127.0.0.1:2080"));
    });

    it("rejects DIRECT, SOCKS and malformed results", () => {
      for (const resolved of [
        "DIRECT",
        "",
        "SOCKS5 127.0.0.1:1080",
        "SOCKS 127.0.0.1:1080; PROXY 127.0.0.1:2080",
        "PROXY 127.0.0.1",
        "PROXY http://127.0.0.1:2080",
      ]) {
        assert.isUndefined(parseProxyEndpoint(resolved), resolved);
      }
    });
  });

  describe("systemProxyEnvPatch", () => {
    it("sets both proxies, enables Node's env proxy and keeps loopback direct", () => {
      assert.deepEqual(systemProxyEnvPatch({}, "PROXY 127.0.0.1:2080"), {
        HTTPS_PROXY: "http://127.0.0.1:2080",
        HTTP_PROXY: "http://127.0.0.1:2080",
        NODE_USE_ENV_PROXY: "1",
        NO_PROXY: FIXED,
      });
    });

    it("merges an inherited bypass list ahead of loopback without duplicates", () => {
      const patch = systemProxyEnvPatch(
        { NO_PROXY: "corp.test,127.0.0.1", no_proxy: "lan.test" },
        "PROXY 127.0.0.1:2080",
      );
      assert.equal(patch?.NO_PROXY, "corp.test,127.0.0.1,lan.test,localhost,::1,.ts.net,.local");
      assert.notProperty(patch, "no_proxy");
    });

    it("returns nothing for DIRECT or SOCKS", () => {
      assert.isUndefined(systemProxyEnvPatch({}, "DIRECT"));
      assert.isUndefined(systemProxyEnvPatch({}, "SOCKS5 127.0.0.1:1080"));
    });
  });

  describe("withSystemProxy", () => {
    const system = {
      HTTPS_PROXY: "http://127.0.0.1:2080",
      HTTP_PROXY: "http://127.0.0.1:2080",
      NODE_USE_ENV_PROXY: "1",
      NO_PROXY: FIXED,
    };
    const snapshot = (
      environment: DesktopShellEnvironmentSnapshot["environment"],
    ): DesktopShellEnvironmentSnapshot => ({
      version: 1,
      type: "shellEnvironment",
      discovered: true,
      platform: "darwin",
      environment,
    });

    it("replaces the nulls a proxy-less login shell reports", () => {
      const result = withSystemProxy(
        snapshot({ PATH: "/usr/bin", HTTPS_PROXY: null, https_proxy: null, NO_PROXY: null }),
        system,
      );
      assert.equal(result.environment.PATH, "/usr/bin");
      assert.equal(result.environment.HTTPS_PROXY, system.HTTPS_PROXY);
      assert.equal(result.environment.HTTP_PROXY, system.HTTP_PROXY);
      assert.equal(result.environment.https_proxy, null);
      assert.equal(result.environment.NO_PROXY, system.NO_PROXY);
      assert.isUndefined((result.environment as Record<string, unknown>)["NODE_USE_ENV_PROXY"]);
      assert.notProperty(result.environment, "no_proxy");
    });

    it("keeps the login shell's bypass entries ahead of loopback", () => {
      const result = withSystemProxy(snapshot({ no_proxy: "shell.test" }), system);
      assert.equal(result.environment.NO_PROXY, `shell.test,${FIXED}`);
      assert.equal(result.environment.no_proxy, "shell.test");
    });

    it("leaves a login shell that sets its own proxy untouched", () => {
      for (const environment of [{ https_proxy: "http://shell.test:3128" }, { ALL_PROXY: "x" }]) {
        const original = snapshot(environment);
        assert.strictEqual(withSystemProxy(original, system), original);
      }
    });

    it("does nothing when no OS proxy was installed", () => {
      const original = snapshot({ HTTPS_PROXY: null });
      assert.strictEqual(withSystemProxy(original, undefined), original);
    });
  });

  describe("makeInstaller", () => {
    it.effect("installs the OS proxy once and does not ask again", () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {};
        const probed: string[] = [];
        yield* install(env, (url) => {
          probed.push(url);
          return Promise.resolve("PROXY 127.0.0.1:2080");
        });
        assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:2080");
        assert.equal(env.HTTP_PROXY, "http://127.0.0.1:2080");
        assert.equal(env.NODE_USE_ENV_PROXY, "1");
        assert.equal(env.NO_PROXY, FIXED);
        assert.lengthOf(probed, 1);
      }),
    );

    it.effect("puts the proxy back after discovery clears it, without asking the OS again", () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {};
        let asked = 0;
        const installer = yield* makeInstaller(
          () => {
            asked += 1;
            return Promise.resolve("PROXY 127.0.0.1:2080");
          },
          env,
          noSettings,
        );
        yield* installer;
        delete env.HTTPS_PROXY;
        delete env.HTTP_PROXY;
        yield* installer;
        assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:2080");
        assert.equal(asked, 1);
      }),
    );

    it.effect("adds the system bypass list to NO_PROXY", () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {};
        yield* install(
          env,
          () => Promise.resolve("PROXY 127.0.0.1:2080"),
          () => Promise.resolve(SCUTIL_OUTPUT),
        );
        assert.equal(env.NO_PROXY, `${FIXED},.crashlytics.com,corp.test`);
        assert.notProperty(env, "no_proxy");
      }),
    );

    it.effect("folds an existing lowercase no_proxy into NO_PROXY without rewriting it", () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = { no_proxy: "lan.test" };
        yield* install(env, () => Promise.resolve("PROXY 127.0.0.1:2080"));
        assert.equal(env.no_proxy, "lan.test");
        assert.equal(env.NO_PROXY, `lan.test,${FIXED}`);
      }),
    );

    it.effect("keeps the fixed fallback when the bypass list cannot be read", () =>
      Effect.gen(function* () {
        const failed: NodeJS.ProcessEnv = {};
        yield* install(
          failed,
          () => Promise.resolve("PROXY 127.0.0.1:2080"),
          () => Promise.reject(new Error("scutil missing")),
        );
        assert.equal(failed.NO_PROXY, FIXED);
        assert.equal(failed.HTTPS_PROXY, "http://127.0.0.1:2080");

        const hung: NodeJS.ProcessEnv = {};
        const fiber = yield* install(
          hung,
          () => Promise.resolve("PROXY 127.0.0.1:2080"),
          () => new Promise<string>(() => {}),
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("3 seconds");
        yield* Fiber.join(fiber);
        assert.equal(hung.NO_PROXY, FIXED);
      }),
    );

    it.effect("does not touch the environment or ask when a proxy is already set", () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = { https_proxy: "http://mine.example.test:3128" };
        let asked = false;
        yield* install(env, () => {
          asked = true;
          return Promise.resolve("PROXY 127.0.0.1:2080");
        });
        assert.deepEqual(env, { https_proxy: "http://mine.example.test:3128" });
        assert.isFalse(asked);
      }),
    );

    it.effect("gives up on a lookup that never answers instead of blocking startup", () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {};
        const fiber = yield* install(env, () => new Promise<string>(() => {})).pipe(
          Effect.forkChild,
        );
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(fiber);
        assert.deepEqual(env, {});
      }),
    );

    it.effect("leaves the environment unchanged for DIRECT and for lookup failures", () =>
      Effect.gen(function* () {
        const direct: NodeJS.ProcessEnv = {};
        yield* install(direct, () => Promise.resolve("DIRECT"));
        assert.deepEqual(direct, {});

        const rejected: NodeJS.ProcessEnv = {};
        yield* install(rejected, () => Promise.reject(new Error("no session")));
        assert.deepEqual(rejected, {});

        const thrown: NodeJS.ProcessEnv = {};
        yield* install(thrown, () => {
          throw new Error("session is undefined");
        });
        assert.deepEqual(thrown, {});
      }),
    );
  });
});
