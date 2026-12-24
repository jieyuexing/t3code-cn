import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { usePreparedConnection } from "~/state/session";

import { DEFAULT_RAIL_CONFIG, type RailConfig } from "./rail.logic";
import { useRailStore } from "./railStore.cn";

/**
 * The environment's rail and a way to change it via `/api/cn/rail`.
 * Shows defaults until loaded and rolls back on a refused save.
 */
export function useRailConfig(environmentId: EnvironmentId | null): {
  readonly config: RailConfig;
  readonly loaded: boolean;
  readonly canEdit: boolean;
  readonly save: (next: RailConfig) => Promise<void>;
} {
  const entry = useRailStore((state) =>
    environmentId === null ? undefined : state.byEnvironmentId[environmentId],
  );
  const ensureLoaded = useRailStore((state) => state.ensureLoaded);
  const saveStore = useRailStore((state) => state.save);
  const prepared = usePreparedConnection(environmentId);
  const connected = prepared._tag === "Some";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches persisted rail config once an environment connects
  useEffect(() => {
    if (environmentId !== null && connected) {
      void ensureLoaded(environmentId);
    }
  }, [environmentId, connected, ensureLoaded]);

  const config = entry?.config ?? DEFAULT_RAIL_CONFIG;
  const loaded = entry?.loaded === true;
  const canEdit = environmentId !== null && connected && entry?.forbidden !== true;

  const save = async (next: RailConfig) => {
    if (environmentId === null) return;
    await saveStore(environmentId, next);
  };

  return { config, loaded, canEdit, save };
}
