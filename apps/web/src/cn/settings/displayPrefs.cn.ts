import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";

/** A device preference for a fork-only display addition; on by default, so off restores upstream. */
function displayPref(key: string) {
  return {
    get: () => readLocalStorageValue(key, true, Schema.Boolean),
    set: (enabled: boolean) => writeLocalStorageValue(key, enabled, true, Schema.Boolean),
    useValue: () => useLocalStorage(key, true, Schema.Boolean)[0],
  };
}

/** The measured speed under replies and in the thread details card. */
export const turnSpeedPref = displayPref("t3code-cn:show-turn-speed:v1");

/** The "Read 3 files and ran 2 commands" line under a running turn without a plan. */
export const liveStepDigestPref = displayPref("t3code-cn:show-live-step-digest:v1");

const hiddenMachinesKey = "t3code-cn:thread-details-hidden-machines:v1";
const hiddenMachinesSchema = Schema.Array(Schema.String);

export function useHiddenThreadDetailsMachines() {
  return useLocalStorage(hiddenMachinesKey, [], hiddenMachinesSchema);
}
