import { BrowserProfileId, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isPublicFaviconHost } from "@t3tools/shared/hostClassification";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import { isBrowserWorkspacePanelKey } from "./browserWorkspaceOwner.cn";

export const BROWSER_WORKSPACE_STORAGE = "t3code-cn:browser-workspace:v1";

export type WorkspaceTab = {
  readonly id: string;
  readonly profileId: string;
  readonly url: string | null;
  readonly pinned: boolean;
  readonly keepRunning: boolean;
  readonly loaded: boolean;
  readonly restoreBlank: boolean;
};

export type WorkspaceLayout = {
  readonly tabs: readonly WorkspaceTab[];
  readonly selected: string | null;
};

export const EMPTY_WORKSPACE: WorkspaceLayout = { tabs: [], selected: null };

// 带查询、片段或高熵路径的地址可能是限时访问链接。仅完整保留可安全重放的地址。
const SENSITIVE_PATH =
  /(?:^|\/)(?:auth|oauth2?|sso|saml|login|logout|signin|sign-in|callback|reset(?:-password)?|password|verify|token|secret|invite|magic-link|session|api|assets)(?:\/|$)/i;
const OPAQUE_SEGMENT = /(?:^|\/)[A-Za-z0-9_+=.-]{24,}(?:\/|$)/;

export function restorableWorkspaceUrl(raw: string): string | null {
  if (raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    const path = decodeURIComponent(url.pathname);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.href.includes("?") ||
      url.href.includes("#") ||
      url.port ||
      !isPublicFaviconHost(url.hostname) ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) ||
      /^[\d.]+$/.test(url.hostname) ||
      !/^\/[\w./-]*$/.test(path) ||
      SENSITIVE_PATH.test(path) ||
      OPAQUE_SEGMENT.test(path)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

function persistedLayout(layout: WorkspaceLayout) {
  const tabs = layout.tabs.flatMap(({ id, profileId, url, pinned, keepRunning, restoreBlank }) => {
    const safeUrl = url === null ? null : restorableWorkspaceUrl(url);
    return (safeUrl === null && !restoreBlank) || profileId === INCOGNITO_BROWSER_PROFILE_ID
      ? []
      : [{ id, profileId, url: safeUrl, pinned, keepRunning, restoreBlank }];
  });
  return {
    tabs,
    selected: tabs.some((tab) => tab.id === layout.selected)
      ? layout.selected
      : (tabs[0]?.id ?? null),
  };
}

const WorkspaceFile = Schema.Struct({
  version: Schema.Literal(1),
  environments: Schema.Record(
    Schema.String,
    Schema.Struct({
      selected: Schema.NullOr(Schema.String),
      tabs: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          profileId: BrowserProfileId,
          url: Schema.NullOr(Schema.String),
          restoreBlank: Schema.Boolean,
          pinned: Schema.Boolean,
          keepRunning: Schema.Boolean,
        }),
      ),
    }),
  ),
});

const decodeWorkspaceFile = Schema.decodeUnknownSync(WorkspaceFile);

export function restoreBrowserWorkspaces(raw: string | null): Record<string, WorkspaceLayout> {
  if (!raw) return {};
  try {
    const saved = decodeWorkspaceFile(JSON.parse(raw));
    return Object.fromEntries(
      Object.entries(saved.environments).map(([environmentId, layout]) => {
        const seen = new Set<string>();
        const tabs = layout.tabs.flatMap((tab) => {
          const url = tab.url === null ? null : restorableWorkspaceUrl(tab.url);
          if (
            (!url && !tab.restoreBlank) ||
            seen.has(tab.id) ||
            !/^[a-z0-9-]{1,80}$/i.test(tab.id) ||
            tab.profileId === INCOGNITO_BROWSER_PROFILE_ID
          )
            return [];
          seen.add(tab.id);
          return [{ ...tab, url, loaded: false }];
        });
        return [
          environmentId,
          {
            tabs,
            selected: tabs.some((tab) => tab.id === layout.selected)
              ? layout.selected
              : (tabs[0]?.id ?? null),
          },
        ];
      }),
    );
  } catch {
    return {};
  }
}

function readWorkspaces() {
  try {
    return restoreBrowserWorkspaces(window.localStorage.getItem(BROWSER_WORKSPACE_STORAGE));
  } catch {
    return {};
  }
}

interface WorkspaceStore {
  readonly environments: Readonly<Record<string, WorkspaceLayout>>;
  readonly update: (
    environmentId: EnvironmentId,
    update: (layout: WorkspaceLayout) => WorkspaceLayout,
  ) => void;
}

export const useBrowserWorkspaceStore = create<WorkspaceStore>()((set) => ({
  environments: readWorkspaces(),
  update: (environmentId, update) =>
    set((state) => {
      const current = state.environments[environmentId] ?? EMPTY_WORKSPACE;
      const next = update(current);
      return next === current
        ? state
        : { environments: { ...state.environments, [environmentId]: next } };
    }),
}));

let lastSaved: string | undefined;
useBrowserWorkspaceStore.subscribe(({ environments }) => {
  const saved = JSON.stringify({
    version: 1,
    environments: Object.fromEntries(
      Object.entries(environments).flatMap(([id, layout]) => {
        const persistent = persistedLayout(layout);
        return persistent.tabs.length > 0 ? [[id, persistent]] : [];
      }),
    ),
  });
  if (saved === lastSaved) return;
  try {
    window.localStorage.setItem(BROWSER_WORKSPACE_STORAGE, saved);
    lastSaved = saved;
  } catch {
    // 存储不可用时仍可用本次运行的标签。
  }
});

export function isRestorableWorkspaceClaim(threadKey: string, tabId: string, raw: string): boolean {
  if (!isBrowserWorkspacePanelKey(threadKey)) return true;
  const environmentId = threadKey.slice(0, threadKey.indexOf(":"));
  const layout = useBrowserWorkspaceStore.getState().environments[environmentId];
  const tab = layout?.tabs.find((candidate) => candidate.id === tabId);
  return (
    tab !== undefined &&
    tab.profileId !== INCOGNITO_BROWSER_PROFILE_ID &&
    ((tab.restoreBlank && raw === "") || (tab.url !== null && restorableWorkspaceUrl(raw) !== null))
  );
}
