import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";

import type { SshSessionPhase } from "./ssh.logic";

export interface SshHostSession {
  readonly alias: string;
  readonly phase: SshSessionPhase;
  readonly error: string | null;
}

/** SSH terminals of one thread, keyed by terminal id so a stale callback can only touch its own terminal. */
export type SshThreadSessions = Readonly<Record<string, SshHostSession>>;

export const EMPTY_SSH_THREAD_SESSIONS: SshThreadSessions = {};

interface SshStoreState {
  readonly open: boolean;
  readonly favorites: ReadonlyArray<string>;
  readonly sessionsByKey: Readonly<Record<string, SshThreadSessions>>;
  readonly setOpen: (open: boolean) => void;
  readonly toggleFavorite: (alias: string) => void;
  readonly setSession: (key: string, terminalId: string, session: SshHostSession) => void;
  /** Applies only while the session is still launching, so late results never overwrite a newer state. */
  readonly settleSession: (
    key: string,
    terminalId: string,
    session: Pick<SshHostSession, "phase" | "error">,
  ) => void;
  readonly dropSessions: (key: string, keep: (terminalId: string) => boolean) => void;
}

function updateThread(
  state: SshStoreState,
  key: string,
  update: (current: SshThreadSessions) => SshThreadSessions,
) {
  const current = state.sessionsByKey[key] ?? EMPTY_SSH_THREAD_SESSIONS;
  const next = update(current);
  return next === current ? state : { sessionsByKey: { ...state.sessionsByKey, [key]: next } };
}

export const useSshStore = create<SshStoreState>()(
  persist(
    (set) => ({
      open: false,
      favorites: [],
      sessionsByKey: {},
      setOpen: (open) => set({ open }),
      toggleFavorite: (alias) =>
        set((state) => ({
          favorites: state.favorites.includes(alias)
            ? state.favorites.filter((item) => item !== alias)
            : [...state.favorites, alias],
        })),
      setSession: (key, terminalId, session) =>
        set((state) =>
          updateThread(state, key, (current) => ({ ...current, [terminalId]: session })),
        ),
      settleSession: (key, terminalId, session) =>
        set((state) =>
          updateThread(state, key, (current) => {
            const existing = current[terminalId];
            return existing?.phase === "launching"
              ? { ...current, [terminalId]: { ...existing, ...session } }
              : current;
          }),
        ),
      dropSessions: (key, keep) =>
        set((state) =>
          updateThread(state, key, (current) => {
            const entries = Object.entries(current);
            const kept = entries.filter(([terminalId]) => keep(terminalId));
            return kept.length === entries.length ? current : Object.fromEntries(kept);
          }),
        ),
    }),
    {
      name: "t3code:cn:ssh:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ favorites: state.favorites }),
    },
  ),
);
