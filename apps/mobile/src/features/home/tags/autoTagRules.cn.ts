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
import * as SecureStore from "expo-secure-store";

import { connectionAtomRuntime } from "../../../connection/runtime";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentSession } from "../../../state/session";
import { isMissingRulesRoute, type ServerAutoTagTitleRule } from "./threadTags.cn";

const AUTO_TAG_RULES_HUB_BASE_PATH = "/api/cn";
const AUTO_TAG_RULES_ROUTE_PATH = "/auto-tag-rules";
const EXCLUDED_TAGS_STORAGE_KEY = "t3code.cn.mobile-excluded-tags";

const ServerAutoTagTitleRuleSchema = Schema.Struct({
  tag: Schema.String,
  titlePatterns: Schema.optional(Schema.Array(Schema.String)),
  projectNamePatterns: Schema.optional(Schema.Array(Schema.String)),
});

const ServerAutoTagTitleRulesPayloadSchema = Schema.Struct({
  version: Schema.Literal(1),
  rules: Schema.Array(ServerAutoTagTitleRuleSchema),
});

const ExcludedTagsSchema = Schema.Array(Schema.String);
const decodeRulesPayload = Schema.decodeUnknownOption(ServerAutoTagTitleRulesPayloadSchema);
const decodeExcludedTags = Schema.decodeUnknownOption(ExcludedTagsSchema);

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
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`mobile-auto-tag-rules-access:${environmentId}`)),
);

function readAutoTagRulesAccess(
  environmentId: EnvironmentId,
  refresh: boolean,
): Promise<DeviceHubAccess | null> {
  const atom = autoTagRulesAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("8 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

function buildAutoTagRulesUrl(access: DeviceHubAccess): string {
  const search = new URLSearchParams(Object.entries(access.query)).toString();
  return search.length > 0
    ? `${access.httpBase}${AUTO_TAG_RULES_ROUTE_PATH}?${search}`
    : `${access.httpBase}${AUTO_TAG_RULES_ROUTE_PATH}`;
}

export async function fetchMobileServerAutoTagRules(
  environmentId: EnvironmentId,
  refresh = false,
): Promise<ReadonlyArray<ServerAutoTagTitleRule> | null> {
  for (const renew of refresh ? [true] : [false, true]) {
    const access = await readAutoTagRulesAccess(environmentId, renew);
    if (access === null) return null;
    const response = await fetch(buildAutoTagRulesUrl(access), {
      method: "GET",
      credentials: access.credentials ? "include" : "same-origin",
    }).catch(() => null);
    if (response === null) return null;
    if (response.status === 401 && !renew) continue;
    if (isMissingRulesRoute(response)) return [];
    if (!response.ok) return null;
    const json = await response.json().catch(() => null);
    const parsed = Option.getOrNull(decodeRulesPayload(json));
    return parsed === null ? null : parsed.rules;
  }
  return null;
}

/** 改标签前取会话所在电脑的规则，失败换新凭证再取一次，仍失败返回 null。 */
export async function fetchTargetAutoTagRules(
  environmentId: EnvironmentId,
): Promise<ReadonlyArray<ServerAutoTagTitleRule> | null> {
  const attempt = (refresh: boolean) =>
    Effect.runPromise(
      Effect.promise(() => fetchMobileServerAutoTagRules(environmentId, refresh)).pipe(
        Effect.timeout("10 seconds"),
        Effect.catchCause(() => Effect.succeed(null)),
      ),
    );
  return (await attempt(false)) ?? (await attempt(true));
}

export async function loadMobileExcludedTags(): Promise<ReadonlyArray<string>> {
  try {
    const raw = await SecureStore.getItemAsync(EXCLUDED_TAGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = Option.getOrNull(decodeExcludedTags(JSON.parse(raw)));
    return parsed ?? [];
  } catch {
    return [];
  }
}

export async function saveMobileExcludedTags(tags: ReadonlyArray<string>): Promise<void> {
  try {
    if (tags.length === 0) {
      await SecureStore.deleteItemAsync(EXCLUDED_TAGS_STORAGE_KEY);
    } else {
      await SecureStore.setItemAsync(EXCLUDED_TAGS_STORAGE_KEY, JSON.stringify(tags));
    }
  } catch {
    // Storage failures degrade gracefully to in-memory state.
  }
}
