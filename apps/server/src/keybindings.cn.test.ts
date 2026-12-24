import { KeybindingsConfig, type KeybindingRule } from "@t3tools/contracts/keybindings";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";

const KeybindingsConfigJson = Schema.fromJsonString(KeybindingsConfig);
const encodeConfig = Schema.encodeEffect(KeybindingsConfigJson);
const decodeConfig = Schema.decodeUnknownEffect(KeybindingsConfigJson);

const layerKeybindings = Keybindings.layer.pipe(
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-keybindings-cn-test-" })),
  ),
);

it.layer(NodeServices.layer)("fork keybindings", (it) => {
  it.effect("adds the prompt refine shortcut to an existing config on startup", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const existing: KeybindingRule[] = [{ key: "mod+r", command: "script.run-tests.run" }];
      yield* fileSystem.makeDirectory(path.dirname(keybindingsConfigPath), { recursive: true });
      const encoded = yield* encodeConfig(existing);
      yield* fileSystem.writeFileString(keybindingsConfigPath, encoded);

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const rawConfig = yield* fileSystem.readFileString(keybindingsConfigPath);
      const persisted = yield* decodeConfig(rawConfig);
      assert.isTrue(
        persisted.some(
          (entry) => entry.command === "composer.refine" && entry.key === "mod+shift+y",
        ),
      );
      assert.isTrue(persisted.some((entry) => entry.command === "script.run-tests.run"));
    }).pipe(Effect.provide(layerKeybindings)),
  );
});
