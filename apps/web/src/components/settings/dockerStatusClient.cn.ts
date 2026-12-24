import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import { DockerStatus } from "@t3tools/contracts/dockerStatus.cn";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession } from "~/state/session";

export type DockerStatusOutcome =
  | { readonly kind: "result"; readonly result: DockerStatus }
  | {
      readonly kind:
        | "disconnected"
        | "forbidden"
        | "expired"
        | "unsupported"
        | "timeout"
        | "invalid"
        | "error";
    };

const decodeDockerStatus = Schema.decodeUnknownOption(DockerStatus);

export async function requestDockerStatus(
  access: DeviceHubAccess,
  signal: AbortSignal,
): Promise<DockerStatusOutcome> {
  const response = await fetch(withDeviceHubQuery(`${access.httpBase}/docker/ps`, access), {
    method: "POST",
    credentials: access.credentials ? "include" : "omit",
    redirect: "error",
    signal,
  });
  switch (response.status) {
    case 401:
      return { kind: "expired" };
    case 403:
      return { kind: "forbidden" };
    case 404:
    case 405:
      return { kind: "unsupported" };
    case 408:
    case 504:
      return { kind: "timeout" };
  }
  if (!response.ok) return { kind: "error" };
  const json: unknown = await response.json().catch(() => null);
  return Option.match(decodeDockerStatus(json), {
    onSome: (result) => ({ kind: "result", result }),
    onNone: () => ({ kind: "invalid" }),
  });
}

export const queryDockerStatus = createRuntimeCommand(connectionAtomRuntime, {
  label: "docker-status",
  execute: Effect.fn("DockerStatus.query")(
    function* (environmentId: EnvironmentId, registry: AtomRegistry.AtomRegistry) {
      const prepared = registry.get(environmentSession.preparedConnectionValueAtom(environmentId));
      if (Option.isNone(prepared)) return { kind: "disconnected" } as const;
      const access = yield* resolveDeviceHubAccess({
        prepared: prepared.value,
        hubBasePath: "/api/cn",
      });
      return yield* Effect.tryPromise({
        try: (signal) => requestDockerStatus(access, signal),
        catch: () => "docker-status-request-failed" as const,
      });
    },
    Effect.timeoutOption("15 seconds"),
    Effect.map(Option.getOrElse(() => ({ kind: "timeout" }) as const)),
    Effect.orElseSucceed(() => ({ kind: "error" }) as const),
  ),
});
