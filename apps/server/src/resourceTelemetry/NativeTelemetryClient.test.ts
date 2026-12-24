import { describe, expect, it, vi } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as NativeTelemetryClient from "./NativeTelemetryClient.ts";
import * as ResourceMonitorBinary from "./ResourceMonitorBinary.ts";

describe("disabled native monitor", () => {
  it.effect("does not resolve or spawn the monitor and refuses retries", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawn = vi.fn(() => Effect.die("disabled monitor must not spawn"));
      const resolve = vi.fn(() => Effect.die("disabled monitor must not resolve a path"));
      yield* Effect.gen(function* () {
        const client = yield* NativeTelemetryClient.make().pipe(
          Effect.provideService(
            ResourceMonitorBinary.ResourceMonitorBinary,
            ResourceMonitorBinary.ResourceMonitorBinary.of({ resolve: Effect.suspend(resolve) }),
          ),
        );
        const health = yield* client.health;
        expect(health.status).toBe("unavailable");
        expect(Option.getOrNull(health.lastError)).toBe(
          "Native resource monitoring is disabled by server configuration.",
        );
        for (const request of [
          client.processTable.pipe(Effect.asVoid),
          client.sampleNow.pipe(Effect.asVoid),
          client.readHistory(1000).pipe(Effect.asVoid),
          client.capabilities.pipe(Effect.asVoid),
          client.hostSystem.pipe(Effect.asVoid),
          client.hostNetwork.pipe(Effect.asVoid),
        ]) {
          const error = yield* Effect.flip(request);
          expect(error._tag).toBe("NativeTelemetryUnavailable");
        }
        expect(yield* client.retry).toBe(false);
        expect(resolve).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
      }).pipe(
        Effect.provideService(ServerConfig.ServerConfig, {
          ...config,
          resourceMonitorEnabled: false,
        }),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, { ...spawner, spawn }),
      );
    }).pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-monitor-client-" })),
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  );
});
