import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

const BROWSER_STUDY_STORAGE_KEY = "t3code-cn:browser-study:v1";

interface BrowserStudyState {
  readonly enabled: boolean;
  readonly blockedHosts: ReadonlyArray<string>;
  /** Whether the local server finds haken; `null` until asked. Not persisted. */
  readonly hakenAvailable: boolean | null;
  readonly setEnabled: (enabled: boolean) => void;
  readonly setHostBlocked: (host: string, blocked: boolean) => void;
  readonly setHakenAvailable: (available: boolean) => void;
}

export const useBrowserStudyStore = create<BrowserStudyState>()(
  persist(
    (set) => ({
      enabled: true,
      blockedHosts: [],
      hakenAvailable: null,
      setEnabled: (enabled) => set({ enabled }),
      setHostBlocked: (host, blocked) =>
        set((state) => ({
          blockedHosts: blocked
            ? [...state.blockedHosts.filter((item) => item !== host), host]
            : state.blockedHosts.filter((item) => item !== host),
        })),
      setHakenAvailable: (hakenAvailable) => set({ hakenAvailable }),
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
  state: Pick<BrowserStudyState, "enabled" | "blockedHosts" | "hakenAvailable">,
  url: string,
): boolean {
  const host = studyPageHost(url);
  return (
    state.enabled &&
    state.hakenAvailable !== false &&
    host !== null &&
    !state.blockedHosts.includes(host)
  );
}
