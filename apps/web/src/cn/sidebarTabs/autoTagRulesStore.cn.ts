import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";
import { create } from "zustand";

import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readPreparedConnection } from "~/state/session";

import { fetchServerAutoTagTitleRules } from "./autoTagRulesClient.cn";
import { setServerAutoTagTitleRules, type ServerAutoTagTitleRule } from "./threadTags.logic";

export interface AutoTagRulesState {
  readonly environmentId: EnvironmentId | null;
  readonly rules: ReadonlyArray<ServerAutoTagTitleRule>;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly ensureLoaded: (preferredEnvironmentId?: EnvironmentId | null) => Promise<void>;
  readonly reload: (preferredEnvironmentId?: EnvironmentId | null) => Promise<void>;
  readonly setRulesForTest: (rules: ReadonlyArray<ServerAutoTagTitleRule>) => void;
  readonly resetForTest: () => void;
}

function resolveAutoTagRulesEnvironmentId(
  preferredEnvironmentId?: EnvironmentId | null,
): EnvironmentId | null {
  const localEnvironmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (localEnvironmentId !== null) return localEnvironmentId;
  if (preferredEnvironmentId && readPreparedConnection(preferredEnvironmentId) !== null) {
    return preferredEnvironmentId;
  }
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  for (const environmentId of catalog.entries.keys()) {
    if (readPreparedConnection(environmentId) !== null) return environmentId;
  }
  return preferredEnvironmentId ?? null;
}

let inFlightLoad: {
  readonly environmentId: EnvironmentId;
  readonly promise: Promise<void>;
} | null = null;
let envSubscribed = false;
let lastPreferredEnv: EnvironmentId | null = null;

function ensureEnvironmentSubscription() {
  if (envSubscribed || typeof window === "undefined") return;
  envSubscribed = true;
  const triggerRefresh = () => {
    const target = resolveAutoTagRulesEnvironmentId(lastPreferredEnv);
    if (target === null) return;
    const state = useAutoTagRulesStore.getState();
    if (state.environmentId !== target && (!state.loaded || state.environmentId === null)) {
      void state.ensureLoaded(lastPreferredEnv);
    }
  };
  appAtomRegistry.subscribe(localEnvironmentIdAtom, triggerRefresh);
  appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, triggerRefresh);
}

async function loadForEnvironment(
  environmentId: EnvironmentId,
  options: { readonly force?: boolean } = {},
): Promise<void> {
  const state = useAutoTagRulesStore.getState();
  if (!options.force && state.loaded && state.environmentId === environmentId) {
    return;
  }
  if (inFlightLoad && inFlightLoad.environmentId === environmentId) {
    return inFlightLoad.promise;
  }

  useAutoTagRulesStore.setState({ loading: true });
  const promise = (async () => {
    const outcome = await fetchServerAutoTagTitleRules(environmentId);
    if (!outcome.ok) {
      // Clear inferred rules when the target server fails or does not expose the endpoint.
      setServerAutoTagTitleRules([]);
      useAutoTagRulesStore.setState({
        environmentId,
        rules: [],
        loaded: false,
        loading: false,
      });
      return;
    }
    setServerAutoTagTitleRules(outcome.rules);
    useAutoTagRulesStore.setState({
      environmentId,
      rules: outcome.rules,
      loaded: true,
      loading: false,
    });
  })().finally(() => {
    if (inFlightLoad?.promise === promise) inFlightLoad = null;
  });

  inFlightLoad = { environmentId, promise };
  return promise;
}

const INITIAL_STATE = {
  environmentId: null as EnvironmentId | null,
  rules: [] as ReadonlyArray<ServerAutoTagTitleRule>,
  loaded: false,
  loading: false,
};

export const useAutoTagRulesStore = create<AutoTagRulesState>()((set) => ({
  ...INITIAL_STATE,
  ensureLoaded: async (preferredEnvironmentId) => {
    if (preferredEnvironmentId) lastPreferredEnv = preferredEnvironmentId;
    ensureEnvironmentSubscription();
    const target = resolveAutoTagRulesEnvironmentId(preferredEnvironmentId);
    if (target === null) return;
    await loadForEnvironment(target);
  },
  reload: async (preferredEnvironmentId) => {
    if (preferredEnvironmentId) lastPreferredEnv = preferredEnvironmentId;
    ensureEnvironmentSubscription();
    const target = resolveAutoTagRulesEnvironmentId(preferredEnvironmentId);
    if (target === null) return;
    await loadForEnvironment(target, { force: true });
  },
  setRulesForTest: (rules) => {
    setServerAutoTagTitleRules(rules);
    set({ rules, loaded: true, loading: false });
  },
  resetForTest: () => {
    inFlightLoad = null;
    lastPreferredEnv = null;
    setServerAutoTagTitleRules([]);
    set(INITIAL_STATE);
  },
}));

export function useServerAutoTagTitleRules(): ReadonlyArray<ServerAutoTagTitleRule> {
  const rules = useAutoTagRulesStore((state) => state.rules);
  const ensureLoaded = useAutoTagRulesStore((state) => state.ensureLoaded);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads server auto-tag title rules once an environment connects
  useEffect(() => {
    void ensureLoaded();
  }, [ensureLoaded]);

  return rules;
}
