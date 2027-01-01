import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

const InstalledPlugin = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  /** Names the exact manifest and code; null when the folder is not a usable plugin. */
  sha256: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type InstalledPlugin = typeof InstalledPlugin.Type;
const decodePlugins = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ plugins: Schema.Array(InstalledPlugin) })),
);

export type PluginAction =
  | { readonly action: "install"; readonly directory: string }
  | { readonly action: "enable"; readonly id: string; readonly sha256: string }
  | { readonly action: "disable"; readonly id: string }
  | { readonly action: "uninstall"; readonly id: string; readonly sha256: string | null };

const accessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      return prepared === null
        ? Effect.never
        : resolveDeviceHubAccess({ prepared, hubBasePath: "/api/cn/plugins" });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`cn-plugins-access:${environmentId}`)),
);

const readAccess = (environmentId: EnvironmentId): Promise<DeviceHubAccess | null> =>
  Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, accessAtom(environmentId), {
      suspendOnWaiting: true,
    }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

/** Resolves with the response text, or throws an error whose message can be shown. */
async function request(environmentId: EnvironmentId, path: string, body?: PluginAction) {
  const m = await getMessages();
  for (const renew of [false, true]) {
    if (renew) appAtomRegistry.refresh(accessAtom(environmentId));
    const access = await readAccess(environmentId);
    if (access === null) throw new Error(m(msg("This machine is not connected.")));
    const response = await fetch(withDeviceHubQuery(`${access.httpBase}${path}`, access), {
      credentials: access.credentials ? "include" : "same-origin",
      ...(body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    }).catch(() => null);
    if (response === null) throw new Error(m(msg("This machine could not be reached.")));
    if (response.status === 401 && !renew) continue;
    const text = await response.text();
    if (response.ok) return text;
    throw new Error(
      Option.getOrNull(decodeRefusal(text))?.error ??
        m(msg`The machine refused the request (${{ status: response.status }}).`),
    );
  }
  throw new Error(m(msg("This machine is not connected.")));
}

/** Reads the installed plugins, after applying `action` when there is one. */
export async function requestPlugins(
  environmentId: EnvironmentId,
  action?: PluginAction,
): Promise<ReadonlyArray<InstalledPlugin>> {
  const reply = Option.getOrNull(decodePlugins(await request(environmentId, "", action)));
  if (reply && new Set(reply.plugins.map(({ id }) => id)).size === reply.plugins.length) {
    return reply.plugins;
  }
  // A server without this route answers with the web app's page.
  const m = await getMessages();
  throw new Error(m(msg("Update T3 Code on this machine to use plugins.")));
}

export const requestPluginBundle = (environmentId: EnvironmentId, id: string, sha256: string) =>
  request(environmentId, `/bundle?${new URLSearchParams({ id, sha256 })}`);
