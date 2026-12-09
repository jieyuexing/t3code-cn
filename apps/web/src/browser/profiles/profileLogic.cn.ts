import {
  BROWSER_PRIVACY_MAX_EXEMPT_SITES,
  BROWSER_PROFILE_MAX_COUNT,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  type BrowserPrivacySettings,
  type BrowserProfile,
  type BrowserProfilePrivacy,
  resolveBrowserProfilePrivacy,
  resolveBrowserProfiles,
} from "@t3tools/contracts";

import { getClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";

/** The default profile is account 1 of every site, so the first extra one is "X 账号 2". */
export function nextAccountName(base: string, takenNames: ReadonlyArray<string>): string {
  const taken = new Set(takenNames);
  const stem = base.slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH - 6);
  for (let index = 2; ; index += 1) {
    const name = `${stem} 账号 ${index}`;
    if (!taken.has(name)) return name;
  }
}

export function pageHostname(url: string): string | null {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === "http:" || protocol === "https:") && hostname !== ""
      ? hostname.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

/** Account names lead with the site people recognise: a bookmark title, else the bare host. */
export function accountBaseName(url: string, bookmarkTitle: string | null): string {
  if (bookmarkTitle && bookmarkTitle.trim() !== "") return bookmarkTitle.trim();
  return pageHostname(url)?.replace(/^www\./, "") ?? "网页";
}

/** Returns null at the profile cap, as the settings page does. */
export async function createBrowserAccount(base: string): Promise<BrowserProfile | null> {
  const current = getClientSettings().browserProfiles;
  if (current.length >= BROWSER_PROFILE_MAX_COUNT) return null;
  const name = nextAccountName(
    base,
    resolveBrowserProfiles(current).map((profile) => profile.name),
  );
  const profile: BrowserProfile = { id: `profile-${randomUUID()}`, name, kind: "persistent" };
  await updateClientSettings({ browserProfiles: [...current, profile] });
  return profile;
}

/** An `undefined` field in the patch removes it, so a zone can go back to the system one. */
export function withProfilePrivacy(
  settings: BrowserPrivacySettings,
  profileId: string,
  patch: { readonly [K in keyof BrowserProfilePrivacy]?: BrowserProfilePrivacy[K] | undefined },
): BrowserPrivacySettings {
  const merged = { ...resolveBrowserProfilePrivacy(settings, profileId), ...patch };
  const next = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as BrowserProfilePrivacy;
  return { ...settings, [profileId]: next };
}

export function isCookieExempt(privacy: BrowserProfilePrivacy, hostname: string): boolean {
  return privacy.cookieExemptSites?.includes(hostname) ?? false;
}

export function withCookieExemption(
  settings: BrowserPrivacySettings,
  profileId: string,
  hostname: string,
  exempt: boolean,
): BrowserPrivacySettings {
  const current = resolveBrowserProfilePrivacy(settings, profileId).cookieExemptSites ?? [];
  const rest = current.filter((entry) => entry !== hostname);
  const cookieExemptSites = exempt
    ? [hostname, ...rest].slice(0, BROWSER_PRIVACY_MAX_EXEMPT_SITES)
    : rest;
  return withProfilePrivacy(settings, profileId, { cookieExemptSites });
}

export function updateBrowserPrivacy(
  update: (settings: BrowserPrivacySettings) => BrowserPrivacySettings,
): Promise<void> {
  return updateClientSettings({ browserPrivacyCn: update(getClientSettings().browserPrivacyCn) });
}
