import { RegistryContext } from "@effect/atom-react";
import {
  resolveLinkedThreadOpen,
  type LinkedThreadTarget,
} from "@t3tools/client-runtime/linked-thread";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  guessThreadLinkRef,
  parseThreadLinkHref,
  threadLinkCandidates,
} from "@t3tools/shared/threadLinks";
import { useNavigate } from "@tanstack/react-router";
import { useContext } from "react";

import { openLinkedThreadRead, resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import {
  readPrimaryEnvironmentId,
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
} from "~/state/environments";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { environmentThreadShells } from "~/state/threads";
import { buildThreadRouteParams } from "~/threadRoutes";

export interface HtmlRenderThreadLinkModifiers {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}

export type HtmlRenderThreadShellLike = Pick<OrchestrationV2ThreadShell, "title" | "lineage">;

export interface HtmlRenderThreadLinkEnv {
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly savedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly readThreadShell: (ref: ScopedThreadRef) => HtmlRenderThreadShellLike | null;
  readonly readThreadRefs: () => ReadonlyArray<ScopedThreadRef>;
  readonly resolveHostRef?: (ref: ScopedThreadRef) => ScopedThreadRef;
  readonly openThreadInPanel: (panelRef: ScopedThreadRef, threadId: ThreadId) => void;
  readonly openLinkedThread: (input: {
    readonly panelRef: ScopedThreadRef | null;
    readonly target: LinkedThreadTarget;
    readonly intent: "panel" | "main";
  }) => void;
  readonly navigateToThread: (
    ref: ScopedThreadRef,
    shell: HtmlRenderThreadShellLike | null,
  ) => void;
}

function resolveTargetThread(
  url: string,
  env: Pick<
    HtmlRenderThreadLinkEnv,
    "threadRef" | "primaryEnvironmentId" | "readThreadShell" | "readThreadRefs"
  >,
): {
  readonly handled: boolean;
  readonly ref: ScopedThreadRef | null;
  readonly shell: HtmlRenderThreadShellLike | null;
} {
  const link = parseThreadLinkHref(url);
  if (link === null) {
    // Reject invalid t3-thread:// URLs here so they never reach shell.openExternal or useOpenLink.
    return { handled: /^t3-thread:/i.test(url), ref: null, shell: null };
  }

  const fallbackEnvironmentId = env.threadRef?.environmentId ?? env.primaryEnvironmentId;
  if (fallbackEnvironmentId !== null) {
    const candidates = threadLinkCandidates(link, fallbackEnvironmentId);
    for (const candidate of candidates) {
      const shell = env.readThreadShell(candidate);
      if (shell !== null) {
        return { handled: true, ref: candidate, shell };
      }
    }
    if (link.environmentId === null) {
      const guessed = guessThreadLinkRef(
        link,
        env.readThreadRefs().filter((ref) => ref.environmentId !== fallbackEnvironmentId),
      );
      if (guessed !== null) {
        return { handled: true, ref: guessed, shell: env.readThreadShell(guessed) };
      }
    }
    return { handled: true, ref: candidates[0] ?? null, shell: null };
  }

  if (link.environmentId !== null) {
    const ref: ScopedThreadRef = { environmentId: link.environmentId, threadId: link.threadId };
    return { handled: true, ref, shell: env.readThreadShell(ref) };
  }

  const guessed = guessThreadLinkRef(link, env.readThreadRefs());
  if (guessed !== null) {
    return { handled: true, ref: guessed, shell: env.readThreadShell(guessed) };
  }
  return { handled: true, ref: null, shell: null };
}

/**
 * Handles `t3-thread://` (and hosted thread link) clicks inside `html_render` frames.
 * Plain clicks open same-environment or linked threads in the right panel without reloading the
 * main thread; Cmd/Ctrl+clicks navigate the main view. Returns `true` when intercepted.
 */
export function openHtmlRenderThreadLink(
  url: string,
  modifiers: HtmlRenderThreadLinkModifiers,
  env: HtmlRenderThreadLinkEnv,
): boolean {
  const resolved = resolveTargetThread(url, env);
  if (!resolved.handled) return false;
  const targetRef = resolved.ref;
  if (targetRef === null) return true;

  const hostRef =
    env.threadRef !== undefined ? (env.resolveHostRef ?? rightPanelHostRef)(env.threadRef) : null;
  if (
    hostRef !== null &&
    targetRef.environmentId === hostRef.environmentId &&
    targetRef.threadId === hostRef.threadId
  ) {
    return true;
  }

  const openInMain = modifiers.metaKey || modifiers.ctrlKey;
  if (env.threadRef !== undefined && targetRef.environmentId !== env.threadRef.environmentId) {
    const linkedLabel = env.linkedEnvironments.get(targetRef.environmentId);
    const openMode = resolveLinkedThreadOpen({
      environmentId: targetRef.environmentId,
      viaEnvironmentId: env.threadRef.environmentId,
      own: env.savedEnvironmentIds.has(targetRef.environmentId)
        ? { connected: env.connectedEnvironmentIds.has(targetRef.environmentId) }
        : undefined,
      linked: linkedLabel !== undefined,
    });
    if (openMode === "linked" && linkedLabel !== undefined) {
      env.openLinkedThread({
        panelRef: env.threadRef,
        target: {
          viaEnvironmentId: env.threadRef.environmentId,
          environmentId: targetRef.environmentId,
          threadId: targetRef.threadId,
          label: linkedLabel,
          title: resolved.shell?.title ?? null,
        },
        intent: openInMain ? "main" : "panel",
      });
      return true;
    }
  }

  if (
    !openInMain &&
    env.threadRef !== undefined &&
    targetRef.environmentId === env.threadRef.environmentId
  ) {
    env.openThreadInPanel(env.threadRef, targetRef.threadId);
    return true;
  }

  env.navigateToThread(targetRef, resolved.shell);
  return true;
}

export function useOpenHtmlRenderThreadLink(
  threadRef: ScopedThreadRef | undefined,
): (url: string, modifiers: HtmlRenderThreadLinkModifiers) => boolean {
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const identities = useEnvironmentIdentities();
  const connectedIds = useConnectedEnvironmentIds();
  const linkedEnvironments = useLinkedEnvironments(threadRef?.environmentId ?? null);

  return (url, modifiers) =>
    openHtmlRenderThreadLink(url, modifiers, {
      threadRef,
      primaryEnvironmentId: readPrimaryEnvironmentId(),
      savedEnvironmentIds: new Set(identities.map((identity) => identity.environmentId)),
      connectedEnvironmentIds: new Set(connectedIds),
      linkedEnvironments,
      readThreadShell: (ref) => registry.get(environmentThreadShells.threadShellAtom(ref)),
      readThreadRefs: () => registry.get(environmentThreadShells.threadRefsAtom),
      openThreadInPanel: (panelRef, threadId) => {
        useRightPanelStore.getState().openThread(panelRef, threadId);
      },
      openLinkedThread: ({ panelRef, target, intent }) => {
        openLinkedThreadRead({ panelRef, target, intent, navigate });
      },
      navigateToThread: (ref, shell) => {
        const routeRef = resolveThreadOpenRoute(ref, shell, false);
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(routeRef),
        });
      },
    });
}
