/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readPreparedConnection } from "~/state/session";

import { DEFAULT_RAIL_CONFIG, sanitizeRailConfig, type RailConfig } from "./rail.logic";
import { fetchRailConfig, saveRailConfig } from "./railClient.cn";

export interface RailEnvironmentEntry {
  readonly config: RailConfig;
  readonly confirmedConfig: RailConfig;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly degraded: boolean;
  readonly forbidden: boolean;
}

const DEFAULT_ENTRY: RailEnvironmentEntry = {
  config: DEFAULT_RAIL_CONFIG,
  confirmedConfig: DEFAULT_RAIL_CONFIG,
  loaded: false,
  loading: false,
  saving: false,
  degraded: false,
  forbidden: false,
};

export interface RailStoreState {
  readonly byEnvironmentId: Readonly<Record<string, RailEnvironmentEntry>>;
  readonly ensureLoaded: (environmentId: EnvironmentId) => Promise<void>;
  readonly save: (environmentId: EnvironmentId, next: RailConfig) => Promise<boolean>;
  readonly resetForTest: () => void;
}

const inFlightLoads = new Map<EnvironmentId, Promise<void>>();
const writeQueues = new Map<EnvironmentId, Promise<void>>();
const pendingWritesByEnv = new Map<EnvironmentId, number>();
const watchedEnvironments = new Set<EnvironmentId>();
let catalogSubscribed = false;

function ensureCatalogSubscription() {
  if (catalogSubscribed || typeof window === "undefined") return;
  catalogSubscribed = true;
  appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, () => {
    for (const environmentId of watchedEnvironments) {
      const entry = useRailStore.getState().byEnvironmentId[environmentId];
      if (!entry?.loaded && readPreparedConnection(environmentId) !== null) {
        void useRailStore.getState().ensureLoaded(environmentId);
      }
    }
  });
}

function updateEntry(
  environmentId: EnvironmentId,
  updater: (current: RailEnvironmentEntry) => RailEnvironmentEntry,
) {
  useRailStore.setState((state) => ({
    byEnvironmentId: {
      ...state.byEnvironmentId,
      [environmentId]: updater(state.byEnvironmentId[environmentId] ?? DEFAULT_ENTRY),
    },
  }));
}

export const useRailStore = create<RailStoreState>()((set, get) => ({
  byEnvironmentId: {},
  ensureLoaded: async (environmentId) => {
    watchedEnvironments.add(environmentId);
    ensureCatalogSubscription();
    const existing = get().byEnvironmentId[environmentId];
    if (existing?.loaded) return;
    if (readPreparedConnection(environmentId) === null) return;
    const inFlight = inFlightLoads.get(environmentId);
    if (inFlight !== undefined) return inFlight;

    updateEntry(environmentId, (current) => ({ ...current, loading: true }));
    const promise = (async () => {
      const outcome = await fetchRailConfig(environmentId);
      if (!outcome.ok) {
        updateEntry(environmentId, (current) => ({ ...current, loading: false }));
        return;
      }
      updateEntry(environmentId, (current) => {
        const pending = pendingWritesByEnv.get(environmentId) ?? 0;
        return {
          ...current,
          config: pending > 0 ? current.config : outcome.payload.config,
          confirmedConfig: outcome.payload.config,
          degraded: outcome.payload.degraded,
          loaded: true,
          loading: false,
        };
      });
    })().finally(() => {
      if (inFlightLoads.get(environmentId) === promise) {
        inFlightLoads.delete(environmentId);
      }
    });

    inFlightLoads.set(environmentId, promise);
    return promise;
  },
  save: (environmentId, next) => {
    const sanitized = sanitizeRailConfig(next);
    const pending = (pendingWritesByEnv.get(environmentId) ?? 0) + 1;
    pendingWritesByEnv.set(environmentId, pending);
    updateEntry(environmentId, (current) => ({
      ...current,
      config: sanitized,
      saving: true,
    }));

    const previousQueue = writeQueues.get(environmentId) ?? Promise.resolve();
    const task = previousQueue.then(async () => {
      const latestConfig = get().byEnvironmentId[environmentId]?.config ?? sanitized;
      const outcome = await saveRailConfig(environmentId, latestConfig);
      const remaining = Math.max(0, (pendingWritesByEnv.get(environmentId) ?? 1) - 1);
      pendingWritesByEnv.set(environmentId, remaining);

      if (!outcome.ok) {
        updateEntry(environmentId, (current) => ({
          ...current,
          config: remaining === 0 ? current.confirmedConfig : current.config,
          saving: remaining > 0,
          forbidden: outcome.status === 403 ? true : current.forbidden,
        }));
        toastManager.add({
          type: "error",
          title: "Could not save the app rail",
          description: outcome.message,
        });
        return false;
      }

      updateEntry(environmentId, (current) => ({
        ...current,
        config: remaining === 0 ? outcome.payload.config : current.config,
        confirmedConfig: outcome.payload.config,
        degraded: outcome.payload.degraded,
        loaded: true,
        saving: remaining > 0,
        forbidden: false,
      }));
      return true;
    });

    writeQueues.set(
      environmentId,
      task.then(
        () => undefined,
        () => undefined,
      ),
    );
    return task;
  },
  resetForTest: () => {
    inFlightLoads.clear();
    writeQueues.clear();
    pendingWritesByEnv.clear();
    watchedEnvironments.clear();
    set({ byEnvironmentId: {} });
  },
}));
