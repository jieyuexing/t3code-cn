import {
  browserProfileTimezone,
  type BrowserPrivacySettings,
  DEFAULT_BROWSER_PROFILE_ID,
  resolveBrowserProfilePrivacy,
} from "@t3tools/contracts";
import type { Session, WebContents } from "electron";
import { webContents as allWebContents } from "electron";
import { getDomain } from "tldts";

import type { BrowserSessionPartitionNamespace } from "./BrowserSession.ts";

let privacySettings: BrowserPrivacySettings = {};
const profileBySession = new WeakMap<Session, string>();
const popupDebuggers = new WeakSet<WebContents>();

/** Profile partitions frame `[environmentId, profileId]` as JSON; bare scopes are the default profile. */
export function profileIdForScope(
  scope: string,
  namespace: BrowserSessionPartitionNamespace | undefined,
): string {
  if (namespace !== "profile") return DEFAULT_BROWSER_PROFILE_ID;
  try {
    const framed: unknown = JSON.parse(scope);
    return Array.isArray(framed) && typeof framed[1] === "string"
      ? framed[1]
      : DEFAULT_BROWSER_PROFILE_ID;
  } catch {
    return DEFAULT_BROWSER_PROFILE_ID;
  }
}

/** Registrable domain (eTLD+1, private suffixes such as github.io included); IPs and bare hosts stand alone. */
export function siteForUrl(rawUrl: string): string | null {
  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (hostname === "") return null;
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
}

export function isThirdPartyRequest(requestUrl: string, topUrl: string | undefined): boolean {
  if (!topUrl) return false;
  const top = siteForUrl(topUrl);
  const request = siteForUrl(requestUrl);
  return top !== null && request !== null && top !== request;
}

const hasHeader = (headers: Record<string, unknown>, name: string) =>
  Object.keys(headers).some((key) => key.toLowerCase() === name);

const withoutHeader = <T>(headers: Record<string, T>, name: string): Record<string, T> =>
  Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== name));

interface RequestContext {
  readonly url: string;
  readonly resourceType: string;
  readonly topUrl: string | undefined;
}

/** Decides cookie blocking for one request; main frames are first-party by definition. */
export function blocksThirdPartyCookies(
  settings: BrowserPrivacySettings,
  profileId: string,
  request: RequestContext,
): boolean {
  const privacy = resolveBrowserProfilePrivacy(settings, profileId);
  if (privacy.level !== "strict" || request.resourceType === "mainFrame") return false;
  if (!isThirdPartyRequest(request.url, request.topUrl)) return false;
  const topSite = request.topUrl ? siteForUrl(request.topUrl) : null;
  // The renderer stores the page's hostname; any host of the same site shares the exemption.
  return !(
    topSite !== null &&
    privacy.cookieExemptSites?.some((host) => siteForUrl(`https://${host}/`) === topSite)
  );
}

/** Every level asks sites not to sell or track (GPC and DNT); strict drops third-party Cookie headers. */
export function privacyRequestHeaders(
  settings: BrowserPrivacySettings,
  profileId: string,
  request: RequestContext,
  requestHeaders: Record<string, string>,
): Record<string, string> {
  const base = blocksThirdPartyCookies(settings, profileId, request)
    ? withoutHeader(requestHeaders, "cookie")
    : requestHeaders;
  return {
    ...base,
    ...(hasHeader(base, "sec-gpc") ? {} : { "Sec-GPC": "1" }),
    ...(hasHeader(base, "dnt") ? {} : { DNT: "1" }),
  };
}

export function privacyResponseHeaders(
  settings: BrowserPrivacySettings,
  profileId: string,
  request: RequestContext,
  responseHeaders: Record<string, Array<string>> | undefined,
): Record<string, Array<string>> | undefined {
  if (!responseHeaders || !hasHeader(responseHeaders, "set-cookie")) return undefined;
  return blocksThirdPartyCookies(settings, profileId, request)
    ? withoutHeader(responseHeaders, "set-cookie")
    : undefined;
}

const requestContext = (details: {
  readonly url: string;
  readonly resourceType: string;
  readonly webContents?: WebContents | undefined;
}): RequestContext => ({
  url: details.url,
  resourceType: details.resourceType,
  topUrl:
    details.webContents && !details.webContents.isDestroyed()
      ? details.webContents.getURL()
      : undefined,
});

const profileOf = (browserSession: Session) =>
  profileBySession.get(browserSession) ?? DEFAULT_BROWSER_PROFILE_ID;

/**
 * Wires a preview session. `onBeforeSendHeaders` keeps one listener per session, so the caller
 * merges `requestHeaders` into its own listener instead of registering a second one here.
 */
export function registerPreviewSession(
  browserSession: Session,
  scope: string,
  namespace: BrowserSessionPartitionNamespace | undefined,
): void {
  profileBySession.set(browserSession, profileIdForScope(scope, namespace));
  browserSession.webRequest.onHeadersReceived(
    { urls: ["http://*/*", "https://*/*"] },
    (details, callback) => {
      const responseHeaders = privacyResponseHeaders(
        privacySettings,
        profileOf(browserSession),
        requestContext(details),
        details.responseHeaders,
      );
      callback(responseHeaders ? { responseHeaders } : {});
    },
  );
}

export function requestHeaders(
  browserSession: Session,
  details: Parameters<typeof requestContext>[0],
  headers: Record<string, string>,
): Record<string, string> {
  return privacyRequestHeaders(
    privacySettings,
    profileOf(browserSession),
    requestContext(details),
    headers,
  );
}

const timezoneFor = (browserSession: Session) =>
  browserProfileTimezone(resolveBrowserProfilePrivacy(privacySettings, profileOf(browserSession)));

const sendTimezone = (target: WebContents, timezoneId: string | null) =>
  target.debugger
    .sendCommand("Emulation.setTimezoneOverride", { timezoneId: timezoneId ?? "" })
    .then(
      () => undefined,
      () => undefined,
    );

/** Replayed by the preview manager whenever it (re)attaches its debugger to a guest. */
export function applyTimezone(target: WebContents): Promise<void> {
  const timezoneId = timezoneFor(target.session);
  return timezoneId === null ? Promise.resolve() : sendTimezone(target, timezoneId);
}

/** Popups (OAuth windows) have no manager debugger, so a timezone needs one of their own. */
const ensurePopupTimezone = (popup: WebContents) => {
  const timezoneId = timezoneFor(popup.session);
  if (timezoneId === null && !popupDebuggers.has(popup)) return;
  if (!popup.debugger.isAttached()) {
    try {
      popup.debugger.attach("1.3");
      popupDebuggers.add(popup);
    } catch {
      return;
    }
  }
  void sendTimezone(popup, timezoneId);
};

const isPreviewGuest = (target: WebContents) => profileBySession.has(target.session);

export function updateSettings(next: BrowserPrivacySettings | undefined): void {
  privacySettings = next ?? {};
  for (const target of allWebContents.getAllWebContents()) {
    if (target.isDestroyed() || !isPreviewGuest(target)) continue;
    if (popupDebuggers.has(target)) ensurePopupTimezone(target);
    else if (target.debugger.isAttached()) void sendTimezone(target, timezoneFor(target.session));
  }
}

/** Ephemeral (incognito) partitions are shared by every incognito tab; the last one out wipes it. */
const clearWhenLastGuestCloses = (guest: WebContents) => {
  const browserSession = guest.session;
  if (browserSession.isPersistent()) return;
  guest.once("destroyed", () => {
    const stillOpen = allWebContents
      .getAllWebContents()
      .some((other) => other !== guest && !other.isDestroyed() && other.session === browserSession);
    if (stillOpen) return;
    void Promise.all([browserSession.clearStorageData(), browserSession.clearCache()]).catch(
      () => undefined,
    );
  });
};

/** WebRTC otherwise lists every local, VPN and Tailscale address as an ICE host candidate. */
export function prepareGuest(guest: WebContents): void {
  guest.setWebRTCIPHandlingPolicy("default_public_interface_only");
  clearWhenLastGuestCloses(guest);
}

export function preparePopup(popup: WebContents): void {
  prepareGuest(popup);
  ensurePopupTimezone(popup);
}
