import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { readHostPowerAccess } from "./hostPowerClient.cn";
import type { VpnSample } from "./vpnTraffic.logic.cn";

export type VpnAction = "status" | "on" | "off";

export interface VpnStatus {
  readonly state: "connected" | "disconnected" | "abnormal" | "unknown";
  readonly autoConnect: boolean;
  readonly authFailures: number;
  /** The `on` or `off` run did not complete; the rest is what was read afterwards. */
  readonly failed?: "timeout" | "error";
}

/** `revoked`: this session may no longer use the switch, or its settings are gone. */
export type VpnReply =
  | { readonly ok: true; readonly status: VpnStatus }
  | { readonly ok: false; readonly reason: "busy" | "revoked" | "unreachable" };

const isRevoked = (response: Response | null) =>
  response !== null && [401, 403, 404].includes(response.status);

/** `executorId` is the server that runs the switch; `environmentId` names the machine it switches. */
async function post(
  executorId: EnvironmentId,
  environmentId: EnvironmentId,
  action: VpnAction | "configured" | "traffic" | "flows",
  signal?: AbortSignal,
): Promise<Response | null> {
  let unauthorized: Response | null = null;
  for (const renew of [false, true]) {
    const access = await readHostPowerAccess(executorId, renew);
    if (access === null) return unauthorized;
    const query = new URLSearchParams(Object.entries(access.query)).toString();
    const response = await fetch(`${access.httpBase}/host/vpn${query ? `?${query}` : ""}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: access.credentials ? "include" : "same-origin",
      body: JSON.stringify({ environmentId, action }),
      ...(signal ? { signal } : {}),
    }).catch(() => null);
    // A failed renewal must not turn a known 401 into a transient network error.
    if (renew) return response?.ok || response?.status === 409 ? response : unauthorized;
    if (response?.status !== 401) return response;
    unauthorized = response;
  }
  return unauthorized;
}

/** Null when this server has no switch for the machine, or will not say. */
export async function readVpnConfigured(
  executorId: EnvironmentId,
  environmentId: EnvironmentId,
): Promise<{ readonly traffic: boolean } | null> {
  const response = await post(executorId, environmentId, "configured", AbortSignal.timeout(20_000));
  if (!response?.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    configured?: unknown;
    traffic?: unknown;
  } | null;
  return body?.configured === true ? { traffic: body.traffic === true } : null;
}

export async function sendVpnAction(
  executorId: EnvironmentId,
  environmentId: EnvironmentId,
  action: VpnAction,
): Promise<VpnReply> {
  // The server allows the switch script 150 seconds and then reads the status.
  const signal = AbortSignal.timeout(action === "status" ? 40_000 : 200_000);
  const response = await post(executorId, environmentId, action, signal);
  if (response?.status === 409) return { ok: false, reason: "busy" };
  if (isRevoked(response)) return { ok: false, reason: "revoked" };
  const body = response?.ok
    ? ((await response.json().catch(() => null)) as VpnStatus | null)
    : null;
  return body === null ? { ok: false, reason: "unreachable" } : { ok: true, status: body };
}

/** Null when the tunnel could not be sampled. Connections are read only when `flows` asks. */
export async function readVpnTraffic(
  executorId: EnvironmentId,
  environmentId: EnvironmentId,
  flows: boolean,
): Promise<VpnSample | "revoked" | null> {
  const response = await post(
    executorId,
    environmentId,
    flows ? "flows" : "traffic",
    // Longer than the server's own limits, so a slow sample is not asked for twice.
    AbortSignal.timeout(30_000),
  );
  if (isRevoked(response)) return "revoked";
  if (!response?.ok) return null;
  const body = (await response.json().catch(() => null)) as { sample?: VpnSample | null } | null;
  return body?.sample ?? null;
}
