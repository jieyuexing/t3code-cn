import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { AcpRegistrySettings } from "../settings.ts";
import {
  CN_DEFAULT_ACP_AGENT_RECORDS,
  applyCnAcpRegistryOverlay,
} from "./supplementalRegistry.cn.ts";

const OFFICIAL_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const CUSTOM_URL = "https://registry.test/registry.json";
const decodeAcpRegistrySettings = Schema.decodeSync(AcpRegistrySettings);

function makeSettings(agentId: string): AcpRegistrySettings {
  return decodeAcpRegistrySettings({ agentId });
}

function makeRegistryJson(agents: ReadonlyArray<AcpRegistrySupport.AcpRegistryAgent>): string {
  return JSON.stringify({ version: "1.0.0", agents });
}

function makeTestLayer(
  execute: Parameters<typeof HttpClient.make>[0],
  environment: NodeJS.ProcessEnv = {},
) {
  return Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    TestProviderHost.layer({ settings: DEFAULT_SERVER_SETTINGS }).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
    Layer.succeed(HostProcess.Platform, "linux"),
    Layer.succeed(HostProcess.Architecture, "x64"),
    Layer.succeed(HostProcess.LinuxLibc, "gnu"),
    Layer.succeed(HostProcess.Environment, environment),
    Layer.succeed(HttpClient.HttpClient, HttpClient.make(execute)),
    Layer.succeed(SpawnExecutableResolution, async (command) =>
      command === "npm" ? "/bin/npm" : undefined,
    ),
  );
}

describe("supplementalRegistry.cn", () => {
  it.effect("injects built-in deepseek-harness by default when registryUrl is omitted", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cn-acp-default-" });
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
      });

      const byBrand = yield* catalog.search({ query: "deepseek" });
      expect(byBrand.agents.map((agent) => agent.id)).toEqual(["deepseek-harness"]);
      expect(byBrand.agents[0]).toMatchObject({
        id: "deepseek-harness",
        name: "DeepSeek Harness",
        version: CN_DEFAULT_ACP_AGENT_RECORDS[0]!.version,
        distribution: "npx",
        icon: null,
      });

      const byCli = yield* catalog.search({ query: "dsh" });
      expect(byCli.agents.map((agent) => agent.id)).toEqual(["deepseek-harness"]);

      const inspection = yield* catalog.inspect(makeSettings("deepseek-harness"));
      expect(inspection).toMatchObject({
        status: "ready",
        agentId: "deepseek-harness",
        version: CN_DEFAULT_ACP_AGENT_RECORDS[0]!.version,
        distribution: "npx",
      });

      const cachedRaw = yield* fileSystem.readFileString(
        path.join(cacheDir, "acp-registry", "registry.json"),
      );
      expect(JSON.parse(cachedRaw)).toEqual({ version: "1.0.0", agents: [] });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeTestLayer((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistryJson([])))),
        ),
      ),
    ),
  );

  it.effect(
    "prefers official registry entries over built-in and external entries with same id",
    () => {
      const officialDeepseek: AcpRegistrySupport.AcpRegistryAgent = {
        id: "deepseek-harness",
        name: "Official DeepSeek Harness",
        version: "0.9.0",
        description: "Official upstream entry.",
        distribution: {
          npx: {
            package: "@deepseek-ai/dsh@0.9.0",
            args: ["--profile", "acp"],
          },
        },
      };
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { paths } = yield* ProviderHost.ProviderHost;
        yield* fileSystem.writeFileString(
          path.join(paths.stateDir, "cn-acp-registry.json"),
          JSON.stringify({
            agents: [
              {
                id: "deepseek-harness",
                name: "External DeepSeek Override",
                version: "0.2.9",
                description: "Should yield to official.",
                distribution: {
                  npx: {
                    package: "@deepseek-ai/dsh@0.2.9",
                  },
                },
              },
            ],
            disabledIds: ["deepseek-harness"],
          }),
        );

        const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-cn-acp-official-",
        });
        const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: path.join(cacheDir, "tools"),
        });

        const search = yield* catalog.search({ query: "deepseek" });
        expect(search.agents).toHaveLength(1);
        expect(search.agents[0]).toMatchObject({
          id: "deepseek-harness",
          name: "Official DeepSeek Harness",
          version: "0.9.0",
        });

        const inspection = yield* catalog.inspect(makeSettings("deepseek-harness"));
        expect(inspection).toMatchObject({
          status: "ready",
          version: "0.9.0",
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeTestLayer((request) => {
            expect(request.url).toBe(OFFICIAL_URL);
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(makeRegistryJson([officialDeepseek])),
              ),
            );
          }),
        ),
      );
    },
  );

  it.effect("hot-reloads external cn-acp-registry.json additions, overrides, and disabledIds", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { paths } = yield* ProviderHost.ProviderHost;
      const overlayPath = path.join(paths.stateDir, "cn-acp-registry.json");
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cn-acp-hot-" });
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
      });

      expect((yield* catalog.search({ query: "cn-demo" })).agents).toHaveLength(0);

      yield* fileSystem.writeFileString(
        overlayPath,
        JSON.stringify({
          agents: [
            {
              id: "cn-demo-agent",
              name: "CN Demo Agent",
              version: "1.0.0",
              description: "Custom domestic ACP agent.",
              distribution: {
                npx: {
                  package: "@cn-demo/acp@1.0.0",
                },
              },
            },
            {
              id: "deepseek-harness",
              name: "DeepSeek Harness",
              version: "0.2.3",
              description: "Overridden version from external JSON.",
              distribution: {
                npx: {
                  package: "@deepseek-ai/dsh@0.2.3",
                  args: ["--profile", "acp"],
                },
              },
            },
          ],
        }),
      );

      const demoSearch = yield* catalog.search({ query: "cn-demo" });
      expect(demoSearch.agents.map((agent) => agent.id)).toEqual(["cn-demo-agent"]);

      const deepseekInspect = yield* catalog.inspect(makeSettings("deepseek-harness"));
      expect(deepseekInspect).toMatchObject({
        status: "ready",
        version: "0.2.3",
      });

      yield* fileSystem.writeFileString(
        overlayPath,
        JSON.stringify({
          agents: [
            {
              id: "cn-demo-agent",
              name: "CN Demo Agent",
              version: "1.1.0",
              description: "Updated without restarting catalog.",
              distribution: {
                npx: {
                  package: "@cn-demo/acp@1.1.0",
                },
              },
            },
          ],
          disabledIds: ["deepseek-harness"],
        }),
      );

      expect((yield* catalog.search({ query: "deepseek" })).agents).toHaveLength(0);
      expect(yield* catalog.inspect(makeSettings("deepseek-harness"))).toEqual({
        status: "not_found",
        agentId: "deepseek-harness",
      });
      expect(yield* catalog.inspect(makeSettings("cn-demo-agent"))).toMatchObject({
        status: "ready",
        version: "1.1.0",
      });

      yield* fileSystem.remove(overlayPath);
      expect((yield* catalog.search({ query: "deepseek" })).agents.map((a) => a.id)).toEqual([
        "deepseek-harness",
      ]);
      expect((yield* catalog.search({ query: "cn-demo" })).agents).toHaveLength(0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeTestLayer((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistryJson([])))),
        ),
      ),
    ),
  );

  it.effect("honors T3_CN_ACP_REGISTRY_FILE over the default stateDir path", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { paths } = yield* ProviderHost.ProviderHost;
      const envDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cn-acp-env-" });
      const envOverlayPath = path.join(envDir, "custom-cn-registry.json");

      yield* fileSystem.writeFileString(
        path.join(paths.stateDir, "cn-acp-registry.json"),
        JSON.stringify({
          agents: [
            {
              id: "ignored-state-agent",
              name: "Ignored State Agent",
              version: "1.0.0",
              description: "Should not load when env override is set.",
              distribution: { npx: { package: "@ignored/agent@1.0.0" } },
            },
          ],
        }),
      );
      yield* fileSystem.writeFileString(
        envOverlayPath,
        JSON.stringify({
          agents: [
            {
              id: "env-custom-agent",
              name: "Env Custom Agent",
              version: "2.0.0",
              description: "Loaded from T3_CN_ACP_REGISTRY_FILE.",
              distribution: { npx: { package: "@env/agent@2.0.0" } },
            },
          ],
        }),
      );

      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cn-acp-env-cat-" });
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
      }).pipe(
        Effect.provideService(HostProcess.Environment, { T3_CN_ACP_REGISTRY_FILE: envOverlayPath }),
      );

      expect((yield* catalog.search({ query: "env-custom" })).agents.map((a) => a.id)).toEqual([
        "env-custom-agent",
      ]);
      expect((yield* catalog.search({ query: "ignored-state" })).agents).toHaveLength(0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeTestLayer((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistryJson([])))),
        ),
      ),
    ),
  );

  it.effect(
    "degrades safely to official registry and emits warnings on corrupt, missing-field, or oversized files",
    () => {
      const officialAgent: AcpRegistrySupport.AcpRegistryAgent = {
        id: "official-demo",
        name: "Official Demo",
        version: "1.0.0",
        description: "Baseline official registry agent.",
        distribution: { npx: { package: "@official/demo@1.0.0" } },
      };
      const logs: Array<Logger.Options<unknown>> = [];
      const drainWarnings = () => {
        const lines = logs
          .filter((entry) => entry.logLevel === "Warn")
          .map((entry) => Logger.formatLogFmt.log(entry));
        logs.length = 0;
        return lines;
      };

      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { paths } = yield* ProviderHost.ProviderHost;
        const overlayPath = path.join(paths.stateDir, "cn-acp-registry.json");
        const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cn-acp-bad-" });
        const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: path.join(cacheDir, "tools"),
        });

        // 1. Missing file: falls back cleanly without blocking or emitting warnings.
        expect((yield* catalog.search({ query: "" })).agents.map((a) => a.id)).toEqual([
          "deepseek-harness",
          "official-demo",
        ]);
        expect(drainWarnings()).toEqual([]);

        // 2. Corrupt JSON: falls back to official + built-in and logs a warning.
        yield* fileSystem.writeFileString(overlayPath, "{ invalid json");
        expect((yield* catalog.search({ query: "" })).agents.map((a) => a.id)).toEqual([
          "deepseek-harness",
          "official-demo",
        ]);
        const corruptWarnings = drainWarnings();
        expect(corruptWarnings.length).toBeGreaterThanOrEqual(1);
        expect(corruptWarnings.join("\n")).toContain("invalid JSON");
        expect(corruptWarnings.join("\n")).toContain(overlayPath);

        // 3. Non-object JSON: falls back and logs a warning.
        yield* fileSystem.writeFileString(overlayPath, JSON.stringify(["not-an-object"]));
        expect((yield* catalog.search({ query: "" })).agents.map((a) => a.id)).toEqual([
          "deepseek-harness",
          "official-demo",
        ]);
        const nonObjectWarnings = drainWarnings();
        expect(nonObjectWarnings.length).toBeGreaterThanOrEqual(1);
        expect(nonObjectWarnings.join("\n")).toContain("non-object");

        // 4. Empty/typo top-level object (missing agents & disabledIds): falls back and warns.
        yield* fileSystem.writeFileString(overlayPath, JSON.stringify({ agent: [] }));
        expect((yield* catalog.search({ query: "" })).agents.map((a) => a.id)).toEqual([
          "deepseek-harness",
          "official-demo",
        ]);
        const missingTopKeysWarnings = drainWarnings();
        expect(missingTopKeysWarnings.length).toBeGreaterThanOrEqual(1);
        expect(missingTopKeysWarnings.join("\n")).toContain("neither agents nor disabledIds");

        // 5. Wrong field types on agents & disabledIds: falls back and warns for both.
        yield* fileSystem.writeFileString(
          overlayPath,
          JSON.stringify({ agents: "not-array", disabledIds: 123 }),
        );
        expect((yield* catalog.search({ query: "" })).agents.map((a) => a.id)).toEqual([
          "deepseek-harness",
          "official-demo",
        ]);
        const wrongTypeWarnings = drainWarnings();
        expect(wrongTypeWarnings.join("\n")).toContain("invalid disabledIds");
        expect(wrongTypeWarnings.join("\n")).toContain("invalid agents array");

        // 6. Missing required fields & invalid schema entries: skips bad ones, keeps valid + official, and warns.
        yield* fileSystem.writeFileString(
          overlayPath,
          JSON.stringify({
            agents: [
              {
                id: "missing-version-and-dist",
                name: "Incomplete Agent",
              },
              {
                id: "bad-http-site",
                name: "Bad Site",
                version: "1.0.0",
                description: "Insecure website URL.",
                website: "http://example.com",
                distribution: { npx: { package: "@bad/site@1.0.0" } },
              },
              {
                id: "bad-unpinned-npx",
                name: "Unpinned Npx",
                version: "1.0.0",
                description: "Missing exact version.",
                distribution: { npx: { package: "@bad/unpinned" } },
              },
              {
                id: "valid-cn-agent",
                name: "Valid CN Agent",
                version: "1.0.0",
                description: "Valid entry alongside invalid entries.",
                distribution: { npx: { package: "@valid/cn@1.0.0" } },
              },
            ],
          }),
        );

        const loaded = yield* catalog.search({ query: "" });
        expect(loaded.agents.map((agent) => agent.id)).toEqual([
          "deepseek-harness",
          "official-demo",
          "valid-cn-agent",
        ]);
        const invalidEntryWarnings = drainWarnings();
        expect(invalidEntryWarnings.length).toBeGreaterThanOrEqual(1);
        expect(invalidEntryWarnings.join("\n")).toContain("ignored invalid entries");
        expect(invalidEntryWarnings.join("\n")).toContain("missing-version-and-dist");

        // 7. Oversized file: falls back and logs a warning.
        const oversized = JSON.stringify({
          agents: [],
          padding: "x".repeat(520 * 1024),
        });
        yield* fileSystem.writeFileString(overlayPath, oversized);
        expect((yield* catalog.search({ query: "valid-cn-agent" })).agents).toHaveLength(0);
        expect((yield* catalog.search({ query: "" })).agents.map((a) => a.id)).toEqual([
          "deepseek-harness",
          "official-demo",
        ]);
        const oversizedWarnings = drainWarnings();
        expect(oversizedWarnings.length).toBeGreaterThanOrEqual(1);
        expect(oversizedWarnings.join("\n")).toContain("oversized");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            makeTestLayer((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(makeRegistryJson([officialAgent])),
                ),
              ),
            ),
            Logger.layer([Logger.make((entry) => logs.push(entry))], {
              mergeWithExisting: false,
            }),
          ),
        ),
      );
    },
  );

  it.effect("isolates upstream tests with custom registryUrl when no external file exists", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { paths } = yield* ProviderHost.ProviderHost;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cn-acp-isolated-" });
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
        registryUrl: CUSTOM_URL,
      });

      expect((yield* catalog.search({ query: "" })).agents).toHaveLength(0);
      expect(yield* catalog.inspect(makeSettings("deepseek-harness"))).toEqual({
        status: "not_found",
        agentId: "deepseek-harness",
      });

      yield* fileSystem.writeFileString(
        path.join(paths.stateDir, "cn-acp-registry.json"),
        JSON.stringify({
          agents: [
            {
              id: "ext-only-agent",
              name: "External Only",
              version: "0.1.0",
              description: "Allowed when external file explicitly exists.",
              distribution: { npx: { package: "@ext/only@0.1.0" } },
            },
          ],
        }),
      );

      expect((yield* catalog.search({ query: "" })).agents.map((a) => a.id)).toEqual([
        "ext-only-agent",
      ]);

      const directBase = { version: "1.0.0", agents: [] };
      const untouched = yield* applyCnAcpRegistryOverlay(directBase, {
        stateDir: cacheDir,
        useBuiltInDefaults: false,
        env: {},
        decodeAgent: () => {
          throw new Error("should not decode when file is missing");
        },
      });
      expect(untouched).toBe(directBase);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeTestLayer((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistryJson([])))),
        ),
      ),
    ),
  );

  it.effect("applies overlay in prepare and resolve including download_failed retry", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { paths } = yield* ProviderHost.ProviderHost;
      const overlayPath = path.join(paths.stateDir, "cn-acp-registry.json");
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cn-acp-resolve-" });

      yield* fileSystem.writeFileString(
        overlayPath,
        JSON.stringify({
          agents: [
            {
              id: "cn-binary-agent",
              name: "CN Binary Agent",
              version: "1.0.0",
              description: "Supplemental binary agent.",
              distribution: {
                binary: {
                  "linux-x86_64": {
                    archive: "https://registry.test/cn-v1.bin",
                    cmd: "./cn-agent",
                    args: ["acp"],
                  },
                },
              },
            },
          ],
        }),
      );

      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
      });

      const prepared = yield* catalog.prepare({ agentId: "cn-binary-agent" });
      expect(prepared).toEqual({
        agentId: "cn-binary-agent",
        version: "1.0.0",
        distribution: "binary",
        prepared: true,
      });

      yield* fileSystem.writeFileString(
        overlayPath,
        JSON.stringify({
          agents: [
            {
              id: "cn-binary-agent",
              name: "CN Binary Agent",
              version: "2.0.0",
              description: "Broken URL before retry.",
              distribution: {
                binary: {
                  "linux-x86_64": {
                    archive: "https://registry.test/cn-missing.bin",
                    cmd: "./cn-agent",
                    args: ["acp"],
                  },
                },
              },
            },
          ],
        }),
      );

      const resolved = yield* catalog.resolve(makeSettings("cn-binary-agent"), "/workspace");
      expect(resolved.spawn.command).toContain(
        "/tools/cn-binary-agent/2.0.1/linux-x86_64/cn-agent",
      );
      expect(resolved.spawn.args).toEqual(["acp"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.unwrap(
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const baseLayer = makeTestLayer(() => Effect.die("unused"));
            return Layer.provideMerge(
              Layer.effect(
                HttpClient.HttpClient,
                Effect.gen(function* () {
                  const { paths } = yield* ProviderHost.ProviderHost;
                  const overlayPath = path.join(paths.stateDir, "cn-acp-registry.json");
                  return HttpClient.make((request) =>
                    Effect.gen(function* () {
                      if (request.url === OFFICIAL_URL) {
                        return HttpClientResponse.fromWeb(
                          request,
                          new Response(makeRegistryJson([])),
                        );
                      }
                      if (request.url === "https://registry.test/cn-missing.bin") {
                        yield* fileSystem
                          .writeFileString(
                            overlayPath,
                            JSON.stringify({
                              agents: [
                                {
                                  id: "cn-binary-agent",
                                  name: "CN Binary Agent",
                                  version: "2.0.1",
                                  description: "Fixed URL picked up on download_failed retry.",
                                  distribution: {
                                    binary: {
                                      "linux-x86_64": {
                                        archive: "https://registry.test/cn-v2.bin",
                                        cmd: "./cn-agent",
                                        args: ["acp"],
                                      },
                                    },
                                  },
                                },
                              ],
                            }),
                          )
                          .pipe(Effect.orDie);
                        return HttpClientResponse.fromWeb(
                          request,
                          new Response("not found", { status: 404 }),
                        );
                      }
                      return HttpClientResponse.fromWeb(request, new Response("#!/bin/sh\n"));
                    }),
                  );
                }),
              ),
              baseLayer,
            );
          }),
        ).pipe(Layer.provide(NodeServices.layer)),
      ),
    ),
  );
});
