import {
  BROWSER_PRIVACY_MAX_EXEMPT_SITES,
  type BrowserPrivacySettings,
  type BrowserProfilePrivacy,
  resolveBrowserProfilePrivacy,
} from "@t3tools/contracts/browserPrivacy.cn";
import {
  BROWSER_PROFILE_MAX_COUNT,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  type BrowserProfile,
  resolveBrowserProfiles,
} from "@t3tools/contracts/browserProfile";

import { persistClientSettingsUpdate } from "~/hooks/useSettings";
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

/** Returns null at the profile cap, checked against the settings the write is applied to. */
export async function createBrowserAccount(base: string): Promise<BrowserProfile | null> {
  const profile: BrowserProfile = { id: `profile-${randomUUID()}`, name: base, kind: "persistent" };
  const persisted = await persistClientSettingsUpdate((current) => {
    if (current.browserProfiles.length >= BROWSER_PROFILE_MAX_COUNT) return current;
    const name = nextAccountName(
      base,
      resolveBrowserProfiles(current.browserProfiles).map((existing) => existing.name),
    );
    return { ...current, browserProfiles: [...current.browserProfiles, { ...profile, name }] };
  });
  return persisted.browserProfiles.find((existing) => existing.id === profile.id) ?? null;
}

export function withProfilePrivacy(
  settings: BrowserPrivacySettings,
  profileId: string,
  patch: Partial<BrowserProfilePrivacy>,
): BrowserPrivacySettings {
  return {
    ...settings,
    [profileId]: { ...resolveBrowserProfilePrivacy(settings, profileId), ...patch },
  };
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

export async function updateBrowserPrivacy(
  update: (settings: BrowserPrivacySettings) => BrowserPrivacySettings,
): Promise<void> {
  await persistClientSettingsUpdate((current) => ({
    ...current,
    browserPrivacyCn: update(current.browserPrivacyCn),
  }));
}
