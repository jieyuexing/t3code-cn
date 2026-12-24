import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";
import { create } from "zustand";

import { loadPromptAdvisorEnabled, savePromptAdvisorEnabled } from "./promptAdvisorConfigClient";

interface AdvisorSwitchState {
  /** What each server answered; a server not asked yet, or not answering, is missing. */
  readonly byEnvironment: Readonly<Record<string, boolean>>;
}

export const useAdvisorSwitchStore = create<AdvisorSwitchState>(() => ({ byEnvironment: {} }));

const asking = new Set<EnvironmentId>();

const remember = (environmentId: EnvironmentId, enabled: boolean) =>
  useAdvisorSwitchStore.setState((state) => ({
    byEnvironment: { ...state.byEnvironment, [environmentId]: enabled },
  }));

function ask(environmentId: EnvironmentId) {
  if (environmentId in useAdvisorSwitchStore.getState().byEnvironment) return;
  if (asking.has(environmentId)) return;
  asking.add(environmentId);
  void loadPromptAdvisorEnabled(environmentId, new AbortController().signal)
    .then((outcome) => {
      if (outcome.ok) remember(environmentId, outcome.value);
    })
    .finally(() => asking.delete(environmentId));
}

/**
 * The context advisor switch on an environment's server, asked once per page; null until it
 * answers, and for a server without the switch.
 */
export function useAdvisorEnabled(environmentId: EnvironmentId | null): boolean | null {
  const enabled = useAdvisorSwitchStore((state) =>
    environmentId === null ? undefined : state.byEnvironment[environmentId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server once for a value that lives there
  useEffect(() => {
    if (environmentId !== null) ask(environmentId);
  }, [environmentId]);
  return enabled ?? null;
}

/** Saves the switch; the store follows only what the server confirmed. */
export async function setAdvisorEnabled(
  environmentId: EnvironmentId,
  enabled: boolean,
): Promise<boolean> {
  const outcome = await savePromptAdvisorEnabled(
    environmentId,
    enabled,
    new AbortController().signal,
  );
  if (outcome.ok) remember(environmentId, outcome.value);
  return outcome.ok;
}
