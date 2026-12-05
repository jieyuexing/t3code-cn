import { assert, describe, it } from "@effect/vitest";
import type { DesktopShellEnvironmentSnapshot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  makeInstaller,
  needsSystemProxy,
  parseProxyEndpoint,
  systemProxyEnvPatch,
  withSystemProxy,
} from "./DesktopSystemProxy.cn.ts";

const install = (env: NodeJS.ProcessEnv, resolveProxy: (url: string) => Promise<string>) =>
  Effect.gen(function* () {
    const installer = yield* makeInstaller(resolveProxy, env);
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
        NO_PROXY: "localhost,127.0.0.1,::1",
        no_proxy: "localhost,127.0.0.1,::1",
      });
    });

    it("merges an inherited bypass list ahead of loopback without duplicates", () => {
      const patch = systemProxyEnvPatch(
        { NO_PROXY: "corp.test,127.0.0.1", no_proxy: "lan.test" },
        "PROXY 127.0.0.1:2080",
      );
      assert.equal(patch?.NO_PROXY, "corp.test,127.0.0.1,lan.test,localhost,::1");
      assert.equal(patch?.no_proxy, patch?.NO_PROXY);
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
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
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
    });

    it("keeps the login shell's bypass entries ahead of loopback", () => {
      const result = withSystemProxy(snapshot({ no_proxy: "shell.test" }), system);
      assert.equal(result.environment.NO_PROXY, "shell.test,localhost,127.0.0.1,::1");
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
        assert.equal(env.NO_PROXY, "localhost,127.0.0.1,::1");
        assert.lengthOf(probed, 1);
      }),
    );

    it.effect("puts the proxy back after discovery clears it, without asking the OS again", () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {};
        let asked = 0;
        const installer = yield* makeInstaller(() => {
          asked += 1;
          return Promise.resolve("PROXY 127.0.0.1:2080");
        }, env);
        yield* installer;
        delete env.HTTPS_PROXY;
        delete env.HTTP_PROXY;
        yield* installer;
        assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:2080");
        assert.equal(asked, 1);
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
