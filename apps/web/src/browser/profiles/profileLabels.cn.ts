import { msg, type M } from "gt-react";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";

export const INCOGNITO_SHARED_NOTE = msg(
  "All incognito tabs share one login session. Closing the last tab clears it.",
);

/** Built-in profiles carry English names from the contract; the fork UI resolves them in the app language. */
export function browserProfileLabel(
  profiles: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  profileId: string,
  resolve: M,
): string {
  if (profileId === DEFAULT_BROWSER_PROFILE_ID) return resolve(msg("Default account"));
  if (profileId === INCOGNITO_BROWSER_PROFILE_ID)
    return resolve(msg({ context: "browser profile" })`Incognito`);
  return (
    profiles.find((profile) => profile.id === profileId)?.name ?? resolve(msg("Deleted account"))
  );
}
