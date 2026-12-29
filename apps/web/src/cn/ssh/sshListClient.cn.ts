import { getMessages, msg } from "gt-react";
import { resolveDeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentSession } from "~/state/session";

import { isSafeSshAlias, parseSshListing, type SshListing } from "./ssh.logic";

export type SshListOutcome =
  | { readonly ok: true; readonly listing: SshListing }
  | { readonly ok: false; readonly message: string };

const sshAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: "/api/cn" });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`cn-ssh-access:${environmentId}`)),
);

function readSshAccess(environmentId: EnvironmentId, refresh: boolean) {
  const atom = sshAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

/** Asks the local environment to list a remote directory; an alias is never sent anywhere else. */
export async function listSshDirectory(
  environmentId: EnvironmentId,
  alias: string,
  path: string | undefined,
  signal?: AbortSignal,
): Promise<SshListOutcome> {
  const resolve = await getMessages();
  if (!isSafeSshAlias(alias)) return { ok: false, message: resolve(msg("Invalid host alias.")) };
  if (appAtomRegistry.get(localEnvironmentIdAtom) !== environmentId) {
    return {
      ok: false,
      message: resolve(msg("Only the local environment can browse remote files.")),
    };
  }
  for (const renew of [false, true]) {
    const access = await readSshAccess(environmentId, renew);
    if (access === null)
      return { ok: false, message: resolve(msg("The local environment is disconnected.")) };
    const query = new URLSearchParams(Object.entries(access.query)).toString();
    const response = await fetch(`${access.httpBase}/ssh/list${query ? `?${query}` : ""}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(path === undefined ? { alias } : { alias, path }),
      credentials: access.credentials ? "include" : "same-origin",
      ...(signal ? { signal } : {}),
    }).catch((cause: unknown) => {
      if (signal?.aborted) throw cause;
      return null;
    });
    if (response === null)
      return { ok: false, message: resolve(msg("Could not reach the local server.")) };
    if (response.status === 401 && !renew) continue;
    const json = (await response.json().catch(() => null)) as {
      readonly error?: unknown;
    } | null;
    if (!response.ok) {
      return {
        ok: false,
        message:
          typeof json?.error === "string"
            ? json.error
            : resolve(msg`Request failed (${{ status: response.status }}).`),
      };
    }
    const listing = parseSshListing(json);
    return listing === null
      ? { ok: false, message: resolve(msg("The server returned unrecognized directory data.")) }
      : { ok: true, listing };
  }
  return {
    ok: false,
    message: resolve(
      msg({ context: "SSH directory request authentication" })`Authentication failed.`,
    ),
  };
}
