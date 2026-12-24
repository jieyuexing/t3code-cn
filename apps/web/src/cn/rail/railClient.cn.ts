/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

import { sanitizeRailConfig, type RailConfig } from "./rail.logic";

const CN_RAIL_HUB_BASE_PATH = "/api/cn";
const CN_RAIL_ROUTE_PATH = "/rail";

export interface RailPayload {
  readonly config: RailConfig;
  readonly degraded: boolean;
}

function cnRailUrl(access: {
  readonly httpBase: string;
  readonly query: Readonly<Record<string, string>>;
}): string {
  const search = new URLSearchParams(Object.entries(access.query)).toString();
  return search.length > 0
    ? `${access.httpBase}${CN_RAIL_ROUTE_PATH}?${search}`
    : `${access.httpBase}${CN_RAIL_ROUTE_PATH}`;
}

function parseRailPayload(value: unknown): RailPayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || typeof record.enabled !== "boolean" || !Array.isArray(record.items)) {
    return null;
  }
  return {
    config: sanitizeRailConfig({ enabled: record.enabled, items: record.items }),
    degraded: record.degraded === true,
  };
}

const railAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({
        prepared,
        hubBasePath: CN_RAIL_HUB_BASE_PATH,
      });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`cn-rail-access:${environmentId}`)),
);

function readRailAccess(
  environmentId: EnvironmentId,
  refresh: boolean,
): Promise<DeviceHubAccess | null> {
  const atom = railAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

export type RailEndpointOutcome =
  | { readonly ok: true; readonly payload: RailPayload }
  | { readonly ok: false; readonly status?: number; readonly message: string };

async function callRailEndpoint(
  environmentId: EnvironmentId,
  request: { readonly method: "GET" } | { readonly method: "PUT"; readonly config: RailConfig },
  signal?: AbortSignal,
): Promise<RailEndpointOutcome> {
  for (const renew of [false, true]) {
    const access = await readRailAccess(environmentId, renew);
    if (access === null) {
      return { ok: false, message: "Not connected to this environment." };
    }
    const response = await fetch(cnRailUrl(access), {
      method: request.method,
      ...(request.method === "PUT"
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              version: 1,
              enabled: request.config.enabled,
              items: request.config.items,
            }),
          }
        : {}),
      credentials: access.credentials ? "include" : "same-origin",
      ...(signal ? { signal } : {}),
    }).catch((cause: unknown) => {
      if (signal?.aborted) throw cause;
      return null;
    });

    if (response === null) {
      return { ok: false, message: "Could not reach the server." };
    }
    if (response.status === 401 && !renew) continue;

    const json = (await response.json().catch(() => null)) as { readonly error?: unknown } | null;
    if (!response.ok) {
      const serverError = typeof json?.error === "string" ? json.error : null;
      return {
        ok: false,
        status: response.status,
        message: serverError ?? `Request failed (${response.status}).`,
      };
    }

    const payload = parseRailPayload(json);
    if (payload === null) {
      return { ok: false, message: "The server returned an unrecognized rail payload." };
    }
    return { ok: true, payload };
  }

  return { ok: false, status: 401, message: "Authentication failed." };
}

export const fetchRailConfig = (
  environmentId: EnvironmentId,
  signal?: AbortSignal,
): Promise<RailEndpointOutcome> => callRailEndpoint(environmentId, { method: "GET" }, signal);

export const saveRailConfig = (
  environmentId: EnvironmentId,
  config: RailConfig,
  signal?: AbortSignal,
): Promise<RailEndpointOutcome> =>
  callRailEndpoint(environmentId, { method: "PUT", config }, signal);
