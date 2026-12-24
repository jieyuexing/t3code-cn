import { resolveDeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession, usePreparedConnection } from "~/state/session";

/** `GET /api/cn/status` from `apps/server/src/http/cnStatusHttp.cn.ts`. */
export interface CnServerStatus {
  readonly dispatch: {
    readonly bridgeFile: string;
    readonly configured: boolean;
    readonly enabled: boolean;
    readonly configPath: string | null;
    readonly leadTiers: ReadonlyArray<string> | null;
    readonly multiDevice: {
      readonly enabled: boolean;
      readonly respectClientSettings: boolean | null;
      readonly clientLoadBalancing: boolean;
    };
  };
}

export type CnServerStatusState =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Unavailable" }
  | { readonly _tag: "Ready"; readonly status: CnServerStatus };

function parseStatus(value: unknown): CnServerStatus | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as { readonly version?: unknown } & Partial<CnServerStatus>;
  return record.version === 1 && typeof record.dispatch?.bridgeFile === "string"
    ? { dispatch: record.dispatch }
    : null;
}

async function fetchCnStatus(environmentId: EnvironmentId): Promise<CnServerStatus | null> {
  const prepared = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
  if (prepared === null) return null;
  const access = await Effect.runPromise(
    resolveDeviceHubAccess({ prepared, hubBasePath: "/api/cn" }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
  if (access === null) return null;
  const search = new URLSearchParams(Object.entries(access.query)).toString();
  const response = await fetch(`${access.httpBase}/status${search ? `?${search}` : ""}`, {
    credentials: access.credentials ? "include" : "same-origin",
  }).catch(() => null);
  if (response === null || !response.ok) return null;
  return parseStatus(await response.json().catch(() => null));
}

/** Read once per environment while connected; the files change only on `universe render`. */
export function useCnServerStatus(environmentId: EnvironmentId | null): CnServerStatusState {
  const connected = usePreparedConnection(environmentId)._tag === "Some";
  const [loaded, setLoaded] = useState<{
    readonly environmentId: EnvironmentId;
    readonly status: CnServerStatus | null;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the server's fork status once the environment connects
  useEffect(() => {
    if (environmentId === null || !connected) return;
    let cancelled = false;
    void fetchCnStatus(environmentId).then((status) => {
      if (!cancelled) setLoaded({ environmentId, status });
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, connected]);

  if (environmentId === null) return { _tag: "Unavailable" };
  if (loaded === null || loaded.environmentId !== environmentId) return { _tag: "Loading" };
  return loaded.status === null
    ? { _tag: "Unavailable" }
    : { _tag: "Ready", status: loaded.status };
}
