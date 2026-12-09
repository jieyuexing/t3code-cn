import * as Schema from "effect/Schema";

import { BrowserProfileId, INCOGNITO_BROWSER_PROFILE_ID } from "./browserProfile.ts";

/** Standard sends GPC/DNT and hides local IPs from WebRTC; strict also blocks third-party cookies. */
export const BrowserPrivacyLevel = Schema.Literals(["standard", "strict"]);
export type BrowserPrivacyLevel = typeof BrowserPrivacyLevel.Type;

export const BROWSER_PRIVACY_MAX_EXEMPT_SITES = 100;

export const BrowserProfilePrivacy = Schema.Struct({
  level: BrowserPrivacyLevel,
  /** IANA zone the profile's pages see; only honoured at the strict level. */
  timezone: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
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

/** Real Chrome users in these zones are common; a zone should match the profile's exit IP. */
export const BROWSER_PRIVACY_TIMEZONES: ReadonlyArray<string> = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Singapore",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
];

function defaultBrowserProfilePrivacy(profileId: string): BrowserProfilePrivacy {
  return { level: profileId === INCOGNITO_BROWSER_PROFILE_ID ? "strict" : "standard" };
}

export function resolveBrowserProfilePrivacy(
  settings: BrowserPrivacySettings | undefined,
  profileId: string,
): BrowserProfilePrivacy {
  return settings?.[profileId] ?? defaultBrowserProfilePrivacy(profileId);
}

/** The zone pages should see, or null to keep the system zone. */
export function browserProfileTimezone(privacy: BrowserProfilePrivacy): string | null {
  return privacy.level === "strict" && privacy.timezone ? privacy.timezone : null;
}
