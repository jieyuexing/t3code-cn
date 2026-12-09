import * as Schema from "effect/Schema";

import { BrowserProfileId, INCOGNITO_BROWSER_PROFILE_ID } from "./browserProfile.ts";

/** Standard sends GPC/DNT and hides local IPs from WebRTC; strict also blocks third-party cookies. */
export const BrowserPrivacyLevel = Schema.Literals(["standard", "strict"]);
export type BrowserPrivacyLevel = typeof BrowserPrivacyLevel.Type;

export const BROWSER_PRIVACY_MAX_EXEMPT_SITES = 100;

export const BrowserProfilePrivacy = Schema.Struct({
  level: BrowserPrivacyLevel,
  /** Page hostnames whose site (eTLD+1) still allows third-party cookies in a strict profile. */
  cookieExemptSites: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(253))).check(
      Schema.isMaxLength(BROWSER_PRIVACY_MAX_EXEMPT_SITES),
    ),
  ),
});
export type BrowserProfilePrivacy = typeof BrowserProfilePrivacy.Type;

export const BrowserPrivacySettings = Schema.Record(BrowserProfileId, BrowserProfilePrivacy);
export type BrowserPrivacySettings = typeof BrowserPrivacySettings.Type;

function defaultBrowserProfilePrivacy(profileId: string): BrowserProfilePrivacy {
  return { level: profileId === INCOGNITO_BROWSER_PROFILE_ID ? "strict" : "standard" };
}

export function resolveBrowserProfilePrivacy(
  settings: BrowserPrivacySettings | undefined,
  profileId: string,
): BrowserProfilePrivacy {
  return settings?.[profileId] ?? defaultBrowserProfilePrivacy(profileId);
}
