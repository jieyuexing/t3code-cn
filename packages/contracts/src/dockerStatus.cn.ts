import * as Schema from "effect/Schema";

export const DockerStatus = Schema.Struct({
  status: Schema.Literals([
    "ok",
    "missing",
    "denied",
    "unavailable",
    "timeout",
    "invalid",
    "error",
  ]),
  source: Schema.Literals(["local", "wsl"]),
  containers: Schema.Array(
    Schema.Struct({ name: Schema.String, image: Schema.String, status: Schema.String }),
  ),
});
export type DockerStatus = typeof DockerStatus.Type;
