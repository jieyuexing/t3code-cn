import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";

// 电脑上的 fork 路由（apps/server/src/http/*.cn.ts）；认证与 autoTagRules.cn.ts 同一套票据加 401 重取。
const HUB_BASE_PATH = "/api/cn";

const accessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: HUB_BASE_PATH });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`mobile-cn-browser-access:${environmentId}`)),
);

function readAccess(environmentId: EnvironmentId, refresh: boolean) {
  const atom = accessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("8 seconds"),
      Effect.orElseSucceed((): DeviceHubAccess | null => null),
    ),
  );
}

/** 第一个已连上的环境当作「电脑」：浏览器的书签、生词本与脚本库都在它那里。 */
export function useBrowserHubEnvironment(): EnvironmentId | null {
  const environments = useWorkspaceEnvironments();
  return (
    environments.find(
      (environment) => environment.isEnabled && environment.connectionState === "connected",
    )?.environmentId ?? null
  );
}

export interface HubResponse {
  readonly status: number;
  readonly text: string;
}

/** 连不上返回 null；调用方据此提示「连不上电脑」而不是报错。 */
export async function hubRequest(
  environmentId: EnvironmentId | null,
  path: string,
  init: {
    readonly method?: string;
    readonly body?: unknown;
    /** 原样发出的二进制内容，代替 `body`。 */
    readonly bytes?: Uint8Array<ArrayBuffer>;
    readonly headers?: Record<string, string>;
    readonly query?: Record<string, string>;
    readonly timeoutMs?: number;
    /** 调用方取消：已取消不再发请求，在途请求立刻断开，不重试。 */
    readonly signal?: AbortSignal;
  } = {},
): Promise<HubResponse | null> {
  if (environmentId === null) return null;
  for (const renew of [false, true]) {
    if (init.signal?.aborted) return null;
    const access = await readAccess(environmentId, renew);
    if (access === null || init.signal?.aborted) return null;
    const search = new URLSearchParams({ ...access.query, ...init.query }).toString();
    const url = `${access.httpBase}${path}${search ? `?${search}` : ""}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
    const cancel = () => controller.abort();
    init.signal?.addEventListener("abort", cancel, { once: true });
    const response = await fetch(url, {
      method: init.method ?? "GET",
      credentials: access.credentials ? "include" : "same-origin",
      signal: controller.signal,
      headers: {
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      ...(init.bytes
        ? { body: init.bytes }
        : init.body === undefined
          ? {}
          : { body: JSON.stringify(init.body) }),
    })
      .then(async (result) => ({ status: result.status, text: await result.text() }))
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer);
        init.signal?.removeEventListener("abort", cancel);
      });
    if (response === null) return null;
    if (response.status === 401 && !renew) continue;
    return response;
  }
  return null;
}

export async function hubJson(
  environmentId: EnvironmentId | null,
  path: string,
  init?: Parameters<typeof hubRequest>[2],
): Promise<unknown> {
  const response = await hubRequest(environmentId, path, init);
  if (response === null || response.status >= 500 || response.status === 401) return null;
  try {
    return JSON.parse(response.text);
  } catch {
    return null;
  }
}
