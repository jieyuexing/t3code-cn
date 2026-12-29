import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "./useLocalStorage";

// "browser" named the fork's former sidebar entry; dropping it would discard a saved list that has it.
const HiddenNavigationEntries = Schema.Array(
  Schema.Literals([...OPTIONAL_NAVIGATION_ENTRIES, "browser"]),
);
const DEFAULT_HIDDEN_ENTRIES: typeof HiddenNavigationEntries.Type = [];

export function useHiddenNavigationEntries() {
  return useLocalStorage(
    "t3code.hiddenNavigationEntries",
    DEFAULT_HIDDEN_ENTRIES,
    HiddenNavigationEntries,
  );
}
