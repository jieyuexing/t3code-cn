import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

import type { ServerAutoTagTitleRule } from "./threadTags.logic";

const AUTO_TAG_RULES_HUB_BASE_PATH = "/api/cn";
const AUTO_TAG_RULES_ROUTE_PATH = "/auto-tag-rules";

const ServerAutoTagTitleRuleSchema = Schema.Struct({
  tag: Schema.String,
  titlePatterns: Schema.optional(Schema.Array(Schema.String)),
  projectNamePatterns: Schema.optional(Schema.Array(Schema.String)),
});

const ServerAutoTagTitleRulesPayloadSchema = Schema.Struct({
  version: Schema.Literal(1),
  rules: Schema.Array(ServerAutoTagTitleRuleSchema),
});

const decodePayload = Schema.decodeUnknownOption(ServerAutoTagTitleRulesPayloadSchema);

export function parseServerAutoTagTitleRulesPayload(
  value: unknown,
): ReadonlyArray<ServerAutoTagTitleRule> | null {
  const parsed = Option.getOrNull(decodePayload(value));
  if (parsed === null) return null;
  return parsed.rules;
}

export function autoTagRulesUrl(access: {
  readonly httpBase: string;
  readonly query: Readonly<Record<string, string>>;
}): string {
  const search = new URLSearchParams(Object.entries(access.query)).toString();
  return search.length > 0
    ? `${access.httpBase}${AUTO_TAG_RULES_ROUTE_PATH}?${search}`
    : `${access.httpBase}${AUTO_TAG_RULES_ROUTE_PATH}`;
}

const autoTagRulesAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({
        prepared,
        hubBasePath: AUTO_TAG_RULES_HUB_BASE_PATH,
      });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`auto-tag-rules-access:${environmentId}`)),
);

function readAutoTagRulesAccess(
  environmentId: EnvironmentId,
  refresh: boolean,
): Promise<DeviceHubAccess | null> {
  const atom = autoTagRulesAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

export type FetchServerAutoTagTitleRulesResult =
  | { readonly ok: true; readonly rules: ReadonlyArray<ServerAutoTagTitleRule> }
  | { readonly ok: false };

export async function fetchServerAutoTagTitleRules(
  environmentId: EnvironmentId,
  signal?: AbortSignal,
): Promise<FetchServerAutoTagTitleRulesResult> {
  for (const renew of [false, true]) {
    const access = await readAutoTagRulesAccess(environmentId, renew);
    if (access === null) {
      return { ok: false };
    }
    const response = await fetch(autoTagRulesUrl(access), {
      method: "GET",
      credentials: access.credentials ? "include" : "same-origin",
      ...(signal ? { signal } : {}),
    }).catch((cause: unknown) => {
      if (signal?.aborted) throw cause;
      return null;
    });

    if (response === null) {
      return { ok: false };
    }
    if (response.status === 401 && !renew) continue;
    if (!response.ok) {
      return { ok: false };
    }

    const json = await response.json().catch(() => null);
    const rules = parseServerAutoTagTitleRulesPayload(json);
    if (rules === null) {
      return { ok: false };
    }
    return { ok: true, rules };
  }

  return { ok: false };
}
