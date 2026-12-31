import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { isRestorableWorkspaceClaim } from "~/browser/workspace/browserWorkspaceStore.cn";

import { JIRA_APP_KEY, type WebAppClaim } from "./webApps.logic.cn";

const WEB_APPS_STORAGE_KEY = "t3code-cn:web-apps:v1";
const MAX_CLAIMS = 200;
const MAX_JIRA_HOSTS = 20;

/** Where a drag put Jira among one environment's bookmarks, while their new order is saved. */
interface JiraMove {
  readonly owner: EnvironmentId;
  readonly before: string | null;
}

interface WebAppStoreState {
  readonly jiraPinned: boolean;
  readonly meetingsPinned: boolean;
  /** The site Jira stands ahead of, per environment owning the bookmarks it is placed among. */
  readonly jiraBefore: Readonly<Record<string, string | null>>;
  /** Oldest first, and only in memory: each is kept or dropped with the order it was made in. */
  readonly jiraMoves: ReadonlyArray<JiraMove>;
  /** The hosts of the issues each environment has read. */
  readonly jiraHosts: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Which tab each app holds, newest last. Kept across reloads like the tabs themselves. */
  readonly claims: ReadonlyArray<WebAppClaim>;
  readonly setJiraPinned: (pinned: boolean) => void;
  readonly setMeetingsPinned: (pinned: boolean) => void;
  /** Places Jira at once; the result keeps the placement, or drops it, when the order's save ends. */
  readonly placeJira: (
    owner: EnvironmentId,
    before: string | null,
  ) => (savedOrder: boolean) => void;
  readonly rememberJiraHosts: (environmentId: EnvironmentId, hosts: ReadonlyArray<string>) => void;
  /** Gives the tab to this app alone, replacing the app's previous tab in that thread. */
  readonly claim: (claim: WebAppClaim) => void;
  readonly resetForTest: () => void;
}

const initialState = {
  jiraPinned: true,
  meetingsPinned: true,
  jiraBefore: {} as Readonly<Record<string, string | null>>,
  jiraMoves: [] as ReadonlyArray<JiraMove>,
  jiraHosts: {} as Readonly<Record<string, ReadonlyArray<string>>>,
  claims: [] as ReadonlyArray<WebAppClaim>,
};

const isClaim = (value: unknown): value is WebAppClaim => {
  if (typeof value !== "object" || value === null) return false;
  const claim = value as Record<string, unknown>;
  return ["threadKey", "appKey", "tabId", "url", "profileId"].every(
    (field) => typeof claim[field] === "string",
  );
};

const isHosts = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((host) => typeof host === "string");

const isBefore = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

function savedRecord<A>(
  value: unknown,
  isEntry: (entry: unknown) => entry is A,
): Readonly<Record<string, A>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => (isEntry(entry) ? [[key, entry]] : [])),
  );
}

export const useWebAppStore = create<WebAppStoreState>()(
  persist(
    (set) => ({
      ...initialState,
      setJiraPinned: (jiraPinned) => set({ jiraPinned }),
      setMeetingsPinned: (meetingsPinned) => set({ meetingsPinned }),
      placeJira: (owner, before) => {
        const move: JiraMove = { owner, before };
        set((state) => ({ jiraMoves: [...state.jiraMoves, move] }));
        return (savedOrder) =>
          set((state) => {
            const at = state.jiraMoves.indexOf(move);
            if (at < 0) return state;
            if (!savedOrder)
              return { jiraMoves: state.jiraMoves.filter((other) => other !== move) };
            // Older moves were overtaken by this one, whatever becomes of their saves.
            return {
              jiraBefore: { ...state.jiraBefore, [owner]: before },
              jiraMoves: state.jiraMoves.filter(
                (other, index) => other.owner !== owner || index > at,
              ),
            };
          });
      },
      rememberJiraHosts: (environmentId, hosts) =>
        set((state) => {
          const known = state.jiraHosts[environmentId] ?? [];
          const added = hosts.filter((host) => !known.includes(host));
          return added.length === 0
            ? state
            : {
                jiraHosts: {
                  ...state.jiraHosts,
                  [environmentId]: [...known, ...added].slice(-MAX_JIRA_HOSTS),
                },
              };
        }),
      claim: (claim) =>
        set((state) => ({
          claims: [
            ...state.claims.filter(
              (entry) =>
                entry.threadKey !== claim.threadKey ||
                (entry.appKey !== claim.appKey && entry.tabId !== claim.tabId),
            ),
            claim,
          ].slice(-MAX_CLAIMS),
        })),
      resetForTest: () => set(initialState),
    }),
    {
      name: WEB_APPS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => window.localStorage),
      partialize: ({ jiraPinned, meetingsPinned, jiraBefore, jiraHosts, claims }) => ({
        jiraPinned,
        meetingsPinned,
        jiraBefore,
        jiraHosts,
        claims: claims.filter(({ threadKey, tabId, url }) =>
          isRestorableWorkspaceClaim(threadKey, tabId, url),
        ),
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Record<string, unknown>;
        return {
          ...current,
          jiraPinned: saved.jiraPinned !== false,
          meetingsPinned: saved.meetingsPinned !== false,
          jiraBefore: savedRecord(saved.jiraBefore, isBefore),
          jiraHosts: savedRecord(saved.jiraHosts, isHosts),
          claims: Array.isArray(saved.claims) ? saved.claims.filter(isClaim) : current.claims,
        };
      },
    },
  ),
);

/** The site Jira stands ahead of among this environment's bookmarks, or `null` for last. */
export const jiraPlacedBefore = (
  state: Pick<WebAppStoreState, "jiraBefore" | "jiraMoves">,
  owner: EnvironmentId,
): string | null => {
  const move = state.jiraMoves.findLast((entry) => entry.owner === owner);
  return move === undefined ? (state.jiraBefore[owner] ?? null) : move.before;
};

/** Whether this tab is the one the Jira app holds in this thread. */
export const isJiraAppTab = (
  claims: ReadonlyArray<WebAppClaim>,
  threadKey: string,
  tabId: string,
) =>
  claims.some(
    (claim) =>
      claim.appKey === JIRA_APP_KEY && claim.threadKey === threadKey && claim.tabId === tabId,
  );
