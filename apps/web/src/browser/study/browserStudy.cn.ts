import { getMessages, msg, type M } from "gt-react";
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
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentSession } from "~/state/session";

import { studyEnabledFor, studyPageHost, useBrowserStudyStore } from "./browserStudyStore.cn";

// Mirrors apps/desktop/src/preview/study/StudyProtocol.cn.ts; the web app cannot import from desktop.
const STUDY_REQUEST_HOST_CHANNEL = "cn-study:request";
const STUDY_RESPONSE_CHANNEL = "cn-study:response";
const STUDY_CONFIG_CHANNEL = "cn-study:config";
const STUDY_COMPOSE_CHANNEL = "cn-study:compose";

export type StudyOutcome =
  | { readonly status: "ok"; readonly data: Record<string, unknown> }
  | { readonly status: "error"; readonly code: string; readonly message: string }
  | { readonly status: "skipped"; readonly reason: string };

interface StudyWebview extends HTMLElement {
  send(channel: string, ...args: ReadonlyArray<unknown>): void;
  getURL(): string;
  getTitle(): string;
}

const studyAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: "/api/cn" });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`browser-study-access:${environmentId}`)),
);

function readStudyAccess(environmentId: EnvironmentId, refresh: boolean) {
  const atom = studyAccessAtom(environmentId);
  if (refresh) appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed((): DeviceHubAccess | null => null),
    ),
  );
}

const notConnected = (resolve: M): StudyOutcome => ({
  status: "error",
  code: "server_unreachable",
  message: resolve(msg("Local server is disconnected")),
});

/** Study always asks this machine's own server: haken lives here, and page text stays local. */
async function callStudy(
  path: "status" | GuestRequest["op"],
  body?: Record<string, unknown>,
): Promise<unknown> {
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (environmentId === null) return null;
  for (const renew of [false, true]) {
    const access = await readStudyAccess(environmentId, renew);
    if (access === null) return null;
    const search = new URLSearchParams(Object.entries(access.query)).toString();
    const response = await fetch(
      `${access.httpBase}/browser/study/${path}${search ? `?${search}` : ""}`,
      {
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        credentials: access.credentials ? "include" : "same-origin",
      },
    ).catch(() => null);
    if (response === null) return null;
    if (response.status === 401 && !renew) continue;
    if (!response.ok) return null;
    return response.json().catch(() => null);
  }
  return null;
}

const asOutcome = (json: unknown, resolve: M): StudyOutcome => {
  if (typeof json !== "object" || json === null) return notConnected(resolve);
  const status = (json as { status?: unknown }).status;
  return status === "ok" || status === "error" || status === "skipped"
    ? (json as StudyOutcome)
    : notConnected(resolve);
};

export async function refreshHakenStatus(): Promise<void> {
  const json = await callStudy("status");
  if (typeof json !== "object" || json === null) return;
  const status = (json as { status?: unknown }).status;
  if (status === "ok" || status === "haken_missing" || status === "haken_outdated") {
    useBrowserStudyStore.getState().setHakenStatus(status);
  }
}

const liveWebviews = new Map<StudyWebview, string>();

function pushConfig(webview: StudyWebview) {
  try {
    webview.send(STUDY_CONFIG_CHANNEL, {
      enabled: studyEnabledFor(useBrowserStudyStore.getState(), webview.getURL()),
    });
  } catch {
    // The guest is not attached yet; dom-ready pushes again.
  }
}

useBrowserStudyStore.subscribe(() => {
  for (const webview of liveWebviews.keys()) pushConfig(webview);
});

const GUEST_OPS = ["lookup", "explain", "vocab", "compose"] as const;

interface GuestRequest {
  readonly id: number;
  readonly op: (typeof GUEST_OPS)[number];
  readonly text: string;
  readonly context?: string;
  readonly translation?: string | null;
  readonly note?: string;
}

function parseGuestRequest(raw: unknown): GuestRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "number" || typeof value.text !== "string") return null;
  const op = GUEST_OPS.find((candidate) => candidate === value.op);
  if (op === undefined) return null;
  return {
    id: value.id,
    op,
    text: value.text,
    ...(typeof value.context === "string" ? { context: value.context } : {}),
    ...(typeof value.translation === "string" ? { translation: value.translation } : {}),
    ...(typeof value.note === "string" ? { note: value.note } : {}),
  };
}

async function answerStudyRequest(
  request: GuestRequest,
  page: { readonly url: string; readonly title: string },
): Promise<StudyOutcome> {
  if (!studyEnabledFor(useBrowserStudyStore.getState(), page.url)) {
    return { status: "skipped", reason: "disabled" };
  }
  const body =
    request.op === "lookup" || request.op === "compose"
      ? { text: request.text, context: request.context, pageUrl: page.url, pageTitle: page.title }
      : request.op === "explain"
        ? { text: request.text, context: request.context }
        : {
            word: request.text,
            translation: request.translation ?? null,
            note: request.note,
            pageUrl: page.url,
          };
  const outcome = asOutcome(await callStudy(request.op, body), await getMessages());
  if (
    outcome.status === "error" &&
    (outcome.code === "haken_missing" || outcome.code === "haken_outdated")
  ) {
    useBrowserStudyStore.getState().setHakenStatus(outcome.code);
  }
  return outcome;
}

/** The AI menu's 中转英／改地道: the tab's page reads its own selection or focused field, as ⌥E does. */
export function requestBrowserCompose(runtimeTabId: string): boolean {
  for (const [webview, tabId] of liveWebviews) {
    if (tabId !== runtimeTabId) continue;
    try {
      webview.focus();
      webview.send(STUDY_COMPOSE_CHANNEL);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** Relays one guest's study requests to the local server; returns the detach. */
export function attachBrowserStudy(element: HTMLElement, runtimeTabId: string): () => void {
  const webview = element as StudyWebview;
  liveWebviews.set(webview, runtimeTabId);
  if (useBrowserStudyStore.getState().hakenStatus === null) void refreshHakenStatus();
  // A first answer can come before the login-shell PATH reaches the server, so ask again until yes.
  const onDomReady = () => {
    pushConfig(webview);
    if (useBrowserStudyStore.getState().hakenStatus !== "ok") void refreshHakenStatus();
  };
  const onMessage = (event: Event) => {
    const { channel, args } = event as Event & { channel?: string; args?: ReadonlyArray<unknown> };
    if (channel !== STUDY_REQUEST_HOST_CHANNEL) return;
    const request = parseGuestRequest(args?.[0]);
    if (request === null) return;
    const page = { url: webview.getURL(), title: webview.getTitle() };
    if (studyPageHost(page.url) === null) return;
    void answerStudyRequest(request, page).then((outcome) => {
      try {
        webview.send(STUDY_RESPONSE_CHANNEL, { id: request.id, outcome });
      } catch {
        // The guest navigated or closed; nobody waits for this answer.
      }
    });
  };
  webview.addEventListener("dom-ready", onDomReady);
  webview.addEventListener("ipc-message", onMessage);
  return () => {
    liveWebviews.delete(webview);
    webview.removeEventListener("dom-ready", onDomReady);
    webview.removeEventListener("ipc-message", onMessage);
  };
}
