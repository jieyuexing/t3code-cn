import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Tracer from "effect/Tracer";

import { SPAN } from "./antigravityUsageFailure.cn.ts";
import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

const readSpanAttributes = Effect.fn("readSpanAttributes")(function* (script: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-cn-" });
  const profileDirectory = path.join(root, "profile");
  yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
  yield* fs.writeFileString(
    path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
    "instance-token",
  );
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: "oauth-personal",
    environment: { PATH: "/usr/bin:/bin" },
    executable: Effect.succeed({ executablePath, version: "1.5.22" }),
  });
  const spans: Tracer.NativeSpan[] = [];
  yield* usage.probe.pipe(
    Effect.withTracer(
      Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          if (options.name === SPAN) spans.push(span);
          return span;
        },
      }),
    ),
  );
  expect(spans).toHaveLength(1);
  return Object.fromEntries(spans[0]!.attributes);
});

describe("Antigravity usage failure evidence (cn)", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))((it) => {
    it.effect("keeps the exit code and stderr of a failed read on its own span", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const failed = yield* readSpanAttributes(
          "echo 'Error: Please sign in to view account usage.' >&2; exit 3",
        );
        expect(failed).toMatchObject({
          "antigravity.usage.exitCode": 3,
          "antigravity.usage.stderr": "Error: Please sign in to view account usage.",
        });
        const ok = yield* readSpanAttributes(`echo '{}'`);
        expect(ok).not.toHaveProperty("antigravity.usage.exitCode");
      }).pipe(Effect.scoped),
    );
  });
});
