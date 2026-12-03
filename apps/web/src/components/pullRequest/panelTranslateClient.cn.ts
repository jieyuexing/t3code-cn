import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

import {
  DEFAULT_PANEL_TARGET_LANG,
  type PanelTranslateOutcome,
  type PanelTranslateResult,
} from "./panelTranslateCache.cn";

const TRANSLATE_BASE_PATH = "/api/cn";
const TRANSLATE_PATH = "/translate";
const CLIENT_TRANSLATE_TIMEOUT_MS = 35_000;

export interface PanelTranslateRequestInput {
  readonly title?: string | null | undefined;
  readonly body: string;
  readonly targetLang?: string | undefined;
  readonly projectId?: string | null | undefined;
}

const failed = (message: string): PanelTranslateOutcome => ({
  ok: false,
  aborted: false,
  message,
});

// The route authenticates like the device hub: a media ticket for bearer and DPoP connections,
// the session cookie otherwise.
const accessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: TRANSLATE_BASE_PATH });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`panel-translate-access:${environmentId}`)),
);

function readAccess(
  environmentId: EnvironmentId,
  refresh: boolean,
): Promise<DeviceHubAccess | null> {
  const atom = accessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

function translateUrl(access: DeviceHubAccess): string {
  const search = new URLSearchParams(Object.entries(access.query)).toString();
  return `${access.httpBase}${TRANSLATE_PATH}${search === "" ? "" : `?${search}`}`;
}

function parseTranslateResponse(value: unknown): PanelTranslateResult | null {
  if (typeof value !== "object" || value === null) return null;
  const { title, body, viaCli, truncated } = value as Record<string, unknown>;
  if (typeof body !== "string" || typeof viaCli !== "boolean" || typeof truncated !== "boolean") {
    return null;
  }
  if (title !== undefined && typeof title !== "string") {
    return null;
  }
  return {
    ...(title !== undefined ? { title } : {}),
    body,
    viaCli,
    truncated,
  };
}

function failureMessage(status: number, serverError: string | null): string {
  if (status === 401) return m(msg("Session expired. Reconnect and try again."));
  if (status === 403) return m(msg("This session does not have permission to translate."));
  if (status === 400) return m(msg("Translation input is invalid or too long."));
  if (serverError && serverError.trim().length > 0) return serverError.trim();
  if (status === 504) return m(msg("Translation timed out. Please try again."));
  return m(msg("Translation failed. Try again."));
}

export async function requestPanelTranslation(
  environmentId: EnvironmentId,
  input: PanelTranslateRequestInput,
  signal: AbortSignal,
): Promise<PanelTranslateOutcome> {
  if (signal.aborted) return { ok: false, aborted: true };

  const requestBody = JSON.stringify({
    ...(input.title !== undefined && input.title !== null ? { title: input.title } : {}),
    body: input.body,
    targetLang: input.targetLang?.trim() || DEFAULT_PANEL_TARGET_LANG,
    ...(input.projectId ? { projectId: input.projectId } : {}),
  });

  const localController = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    localController.abort();
  }, CLIENT_TRANSLATE_TIMEOUT_MS);
  const onCallerAbort = () => localController.abort();
  signal.addEventListener("abort", onCallerAbort, { once: true });

  try {
    for (const renew of [false, true]) {
      const access = await readAccess(environmentId, renew);
      if (signal.aborted) return { ok: false, aborted: true };
      if (timedOut) return failed(m(msg("Translation timed out. Please try again.")));
      if (access === null) {
        return failed(m(msg("Not connected to the environment yet. Try again shortly.")));
      }

      const response = await fetch(translateUrl(access), {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: access.credentials ? "include" : "same-origin",
        body: requestBody,
        signal: localController.signal,
      }).catch(() => null);

      if (signal.aborted) return { ok: false, aborted: true };
      if (timedOut) return failed(m(msg("Translation timed out. Please try again.")));
      if (response === null) {
        return failed(m(msg("Could not reach the server. Check your connection and try again.")));
      }
      if (response.status === 401 && !renew) continue;
      if (!response.ok) {
        const errBody = (await response.json().catch(() => null)) as { error?: unknown } | null;
        const serverError = errBody && typeof errBody.error === "string" ? errBody.error : null;
        return failed(failureMessage(response.status, serverError));
      }

      const parsed = parseTranslateResponse(await response.json().catch(() => null));
      return parsed === null
        ? failed(m(msg("The server returned an unrecognized response.")))
        : { ok: true, result: parsed };
    }
    return failed(failureMessage(401, null));
  } finally {
    clearTimeout(timeoutId);
    signal.removeEventListener("abort", onCallerAbort);
  }
}
