import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type HakenStatus = "ok" | "haken_missing" | "haken_outdated";

/** The AI menu note for a haken that cannot serve lookups, or null when it can (or is unknown). */
export function hakenStatusNote(status: HakenStatus | null): string | null {
  if (status === "haken_missing") return msg("Lookup unavailable on this machine");
  if (status === "haken_outdated") return msg("Lookup unsupported by the local version");
  return null;
}

const BROWSER_STUDY_STORAGE_KEY = "t3code-cn:browser-study:v1";

interface BrowserStudyState {
  readonly enabled: boolean;
  readonly blockedHosts: ReadonlyArray<string>;
  /** What the local server says about haken; `null` until asked. Not persisted. */
  readonly hakenStatus: HakenStatus | null;
  readonly setEnabled: (enabled: boolean) => void;
  readonly setHostBlocked: (host: string, blocked: boolean) => void;
  readonly setHakenStatus: (status: HakenStatus) => void;
}

export const useBrowserStudyStore = create<BrowserStudyState>()(
  persist(
    (set) => ({
      enabled: true,
      blockedHosts: [],
      hakenStatus: null,
      setEnabled: (enabled) => set({ enabled }),
      setHostBlocked: (host, blocked) =>
        set((state) => ({
          blockedHosts: blocked
            ? [...state.blockedHosts.filter((item) => item !== host), host]
            : state.blockedHosts.filter((item) => item !== host),
        })),
      setHakenStatus: (hakenStatus) => set({ hakenStatus }),
    }),
    {
      name: BROWSER_STUDY_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ enabled: state.enabled, blockedHosts: state.blockedHosts }),
    },
  ),
);

export function studyPageHost(url: string): string | null {
  const parsed = URL.parse(url);
  return parsed !== null && (parsed.protocol === "http:" || parsed.protocol === "https:")
    ? parsed.hostname.toLowerCase()
    : null;
}

/** The page-level gate; the server still skips intranet and company sites on its own. */
export function studyEnabledFor(
  state: Pick<BrowserStudyState, "enabled" | "blockedHosts" | "hakenStatus">,
  url: string,
): boolean {
  const host = studyPageHost(url);
  return (
    state.enabled &&
    hakenStatusNote(state.hakenStatus) === null &&
    host !== null &&
    !state.blockedHosts.includes(host)
  );
}
