import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg, type M } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

import { buildHostPowerUrl, type HostPowerAction } from "./environmentMoreTools.logic.cn";

const HOST_POWER_HUB_BASE_PATH = "/api/cn";

const hostPowerAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: HOST_POWER_HUB_BASE_PATH });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`host-power-access:${environmentId}`)),
);

export function readHostPowerAccess(
  environmentId: EnvironmentId,
  refresh: boolean,
): Promise<DeviceHubAccess | null> {
  const atom = hostPowerAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

export type HostPowerOutcome =
  | {
      readonly ok: true;
      readonly action: HostPowerAction;
      readonly delayMs: number;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

function mapHostPowerErrorMessage(status: number, serverError: string | null, m: M): string {
  if (status === 401) return m(msg("Session expired. Reconnect and try again."));
  if (status === 403) {
    return m(msg("This session does not have permission to restart or shut down this machine."));
  }
  if (status === 404) {
    return m(
      msg(
        "This environment's T3 version does not support host power controls yet. Update it first.",
      ),
    );
  }
  return serverError && serverError.trim().length > 0
    ? serverError.trim()
    : m(msg("Power command failed. Please try again."));
}

export async function sendHostPowerAction(input: {
  readonly environmentId: EnvironmentId;
  readonly action: HostPowerAction;
  readonly signal?: AbortSignal | undefined;
}): Promise<HostPowerOutcome> {
  const m = await getMessages();
  for (const renew of [false, true]) {
    const access = await readHostPowerAccess(input.environmentId, renew);
    if (access === null) {
      return {
        ok: false,
        message: m(msg("Not connected to the environment yet. Try again shortly.")),
      };
    }

    const url = buildHostPowerUrl(access);
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: access.credentials ? "include" : "same-origin",
      body: JSON.stringify({ action: input.action }),
      ...(input.signal ? { signal: input.signal } : {}),
    }).catch(() => null);

    if (response === null) {
      return {
        ok: false,
        message: m(msg("Could not reach the server. Check your connection and try again.")),
      };
    }

    if (response.status === 401 && !renew) {
      continue;
    }

    const payload = (await response.json().catch(() => null)) as {
      readonly error?: unknown;
      readonly delayMs?: unknown;
    } | null;

    if (!response.ok) {
      return {
        ok: false,
        message: mapHostPowerErrorMessage(
          response.status,
          typeof payload?.error === "string" ? payload.error : null,
          m,
        ),
      };
    }

    return {
      ok: true,
      action: input.action,
      delayMs: typeof payload?.delayMs === "number" ? payload.delayMs : 5_000,
    };
  }

  return {
    ok: false,
    message: m(msg("Session expired. Reconnect and try again.")),
  };
}
