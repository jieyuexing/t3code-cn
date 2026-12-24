import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReactNode } from "react";

export interface PluginViewTarget {
  readonly kind: "plugin-view";
  readonly pluginId: string;
  readonly viewId: string;
  readonly title?: string;
}

/** The shell knows only these kinds; each is drawn by one adapter. */
export type CompanionTarget =
  | PluginViewTarget
  | { readonly kind: "direct-feed"; readonly feedId: string }
  | { readonly kind: "site-lens"; readonly lensId: string };

export interface CompanionRule {
  readonly id: string;
  readonly title: string;
  readonly urlPattern: string;
  readonly target: CompanionTarget;
  readonly autoOpen: boolean;
}

/** The browser tab a sidebar is shown beside. */
export interface CompanionPageInfo {
  readonly url: string;
  readonly title: string | null;
  readonly tabId: string | null;
}

export interface AvailableCompanionTarget {
  readonly target: CompanionTarget;
  readonly label: string;
}

export type DirectFeedTarget = Extract<CompanionTarget, { readonly kind: "direct-feed" }>;

export interface CompanionAdapterProps<T extends CompanionTarget> {
  readonly target: T;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly page: CompanionPageInfo;
  /** Whether the browser panel is on screen; a hidden panel keeps no live view. */
  readonly visible: boolean;
  readonly onChangeTarget: () => void;
  /** Present when the sidebar covers the page, so a feed that loads a page can hand the panel back to it. */
  readonly onShowPage?: (() => void) | undefined;
}

/** Draws one kind of target inside the companion sidebar. */
export interface CompanionAdapter<T extends CompanionTarget> {
  readonly kind: T["kind"];
  readonly Render: (props: CompanionAdapterProps<T>) => ReactNode;
}

export function companionTargetKey(target: CompanionTarget): string {
  switch (target.kind) {
    case "plugin-view":
      return `plugin-view:${target.pluginId}:${target.viewId}`;
    case "direct-feed":
      return `direct-feed:${target.feedId}`;
    case "site-lens":
      return `site-lens:${target.lensId}`;
  }
}
