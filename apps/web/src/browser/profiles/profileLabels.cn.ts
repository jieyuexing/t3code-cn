import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";

export const INCOGNITO_SHARED_NOTE = "所有无痕标签共用一个登录状态，关掉最后一个无痕标签就清空。";

/** Built-in profiles carry English names from the contract; the fork UI shows them in Chinese. */
export function browserProfileLabel(
  profiles: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  profileId: string,
): string {
  if (profileId === DEFAULT_BROWSER_PROFILE_ID) return "默认账号";
  if (profileId === INCOGNITO_BROWSER_PROFILE_ID) return "无痕";
  return profiles.find((profile) => profile.id === profileId)?.name ?? "已删除的账号";
}
