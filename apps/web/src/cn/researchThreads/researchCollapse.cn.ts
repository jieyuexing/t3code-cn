import * as Schema from "effect/Schema";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";

/** 存收起的主会话，所以新关联默认展开。 */
const COLLAPSED_KEY = "t3code:sidebar:collapsed-research";
const Collapsed = Schema.Array(Schema.String);
const NONE: ReadonlyArray<string> = [];
const MAX_COLLAPSED = 200;

export function useResearchCollapsed(mainKey: string) {
  const [collapsed, setCollapsed] = useLocalStorage(COLLAPSED_KEY, NONE, Collapsed);
  return [
    collapsed.includes(mainKey),
    () =>
      setCollapsed((keys) =>
        keys.includes(mainKey)
          ? keys.filter((key) => key !== mainKey)
          : [...keys, mainKey].slice(-MAX_COLLAPSED),
      ),
  ] as const;
}

export function expandResearch(mainKey: string) {
  writeLocalStorageValue(
    COLLAPSED_KEY,
    (keys) => (keys.includes(mainKey) ? keys.filter((key) => key !== mainKey) : keys),
    NONE,
    Collapsed,
  );
}
