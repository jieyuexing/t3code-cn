import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useState } from "react";

import { getFloatBrowserOnClose } from "~/browser/floatBrowserOnClose.cn";
import {
  floatPanelSurfaceOnClose,
  panelSurfaceMiniPlayerSource,
} from "~/components/preview/agentOpenedPreviews";
import { useBrowserWorkspaceAvailable } from "~/browser/workspace/browserWorkspace.cn";
import {
  browserWorkspaceRef,
  isBrowserWorkspaceRef,
} from "~/browser/workspace/browserWorkspaceOwner.cn";
import { useComposerDraftStore } from "~/composerDraftStore";
import {
  isPreviewSupportedInRuntime,
  useThreadPreviewState,
  type ThreadPreviewState,
} from "~/previewStateStore";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
  type ThreadRightPanelState,
} from "~/rightPanelStore";
import { useEnvironmentSupportsServerBrowser, useQuietThreadShell } from "~/state/entities";
import { environmentUnreachableAtom } from "~/state/presentation";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "~/state/session";
import { useEnvironmentShellStatus } from "~/state/shell";
import { environmentThreadShells, useEnvironmentThread } from "~/state/threads";
import { isThreadRouteSnapshotAuthoritative } from "~/threadRoutes";

import {
  isPinnedBrowserSourceInvalid,
  resolvePinnedBrowserPresentation,
  samePinnedPanelState,
} from "./pinnedBrowserLogic.cn";
import { isSamePinnedThreadRef, usePinnedBrowserStore } from "./pinnedBrowserStore.cn";

export interface PinnedBrowserHostState {
  readonly sourceThreadRef: ScopedThreadRef | null;
  readonly overlayActive: boolean;
  readonly panelState: ThreadRightPanelState;
  readonly previewState: ThreadPreviewState;
  readonly canOperatePreview: boolean;
  readonly serverBrowser: boolean;
  readonly isSourceActiveThread: boolean;
}

export function usePinnedBrowserHost(input: {
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly embedded: boolean;
  readonly poppedOut: boolean;
  readonly prefersPlanSidebarSheet: boolean;
}): PinnedBrowserHostState {
  const { activeThreadRef, embedded, poppedOut, prefersPlanSidebarSheet } = input;
  const previewSupported = isPreviewSupportedInRuntime();
  const canUsePinnedBrowser = previewSupported && !embedded && !poppedOut;
  const storedSourceRef = usePinnedBrowserStore((state) => state.sourceThreadRef);
  const workspaceAvailable = useBrowserWorkspaceAvailable(activeThreadRef?.environmentId ?? null);
  const workspaceRef =
    activeThreadRef && workspaceAvailable && !embedded && !poppedOut
      ? browserWorkspaceRef(activeThreadRef.environmentId)
      : null;
  const workspacePanel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, workspaceRef),
  );
  const workspaceActive = workspacePanel.isOpen;
  const sourceThreadRef = embedded || poppedOut ? null : storedSourceRef;

  const sourcePanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, sourceThreadRef),
  );
  const sourcePreviewState = useThreadPreviewState(sourceThreadRef ?? activeThreadRef);
  const workspacePreviewState = useThreadPreviewState(workspaceRef);
  const canOperatePreview = useEnvironmentScope(
    sourceThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const previewScopeDenied = useEnvironmentScopeDenied(
    sourceThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const serverBrowser = useEnvironmentSupportsServerBrowser(sourceThreadRef?.environmentId ?? null);

  const shell = useQuietThreadShell(sourceThreadRef);
  const draftThread = useComposerDraftStore((store) =>
    sourceThreadRef ? store.getDraftThreadByRef(sourceThreadRef) : null,
  );
  const shellStatus = useEnvironmentShellStatus(sourceThreadRef?.environmentId ?? null);
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(sourceThreadRef?.environmentId ?? null),
  );
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hiddenByTagFilter = sourceThreadRef !== null && hiddenKeys.has(threadKey(sourceThreadRef));
  const needsUnlistedDetail = sourceThreadRef !== null && shell === null && draftThread === null;
  const unlistedThreadDetail = useEnvironmentThread(
    needsUnlistedDetail ? sourceThreadRef.environmentId : null,
    needsUnlistedDetail ? sourceThreadRef.threadId : null,
  );

  const sourceInvalid = isPinnedBrowserSourceInvalid({
    previewSupported,
    hasSource: sourceThreadRef !== null,
    bootstrapComplete,
    serverThreadExists: shell !== null,
    serverThreadDeleted: shell?.deletedAt != null,
    serverThreadArchived: shell?.archivedAt != null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
    hiddenByTagFilter,
    environmentUnreachable,
    previewScopeDenied,
  });

  const presentation = resolvePinnedBrowserPresentation({
    canUsePinnedBrowser,
    sourceThreadRef,
    sourcePanelState,
    sourceActivePreviewTabId: sourcePreviewState.activeTabId,
    sourceInvalid,
    prefersPlanSidebarSheet,
  });

  // 只响应当前聊天里主动打开的内容。切换会话、后台同步和关闭标签都不能抢走固定栏。
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 订阅面板操作，覆盖文件、链接和快捷键等所有入口
  useEffect(() => {
    if ((!presentation.overlayActive && !workspaceActive) || !activeThreadRef) return;
    const key = scopedThreadKey(activeThreadRef);
    const sourceActive = isSamePinnedThreadRef(sourceThreadRef, activeThreadRef);
    return useRightPanelStore.subscribe((next, previous) => {
      if (
        next.userActionRevisionByThreadKey[key] === previous.userActionRevisionByThreadKey[key] ||
        next.closeRevisionByThreadKey[key] !== previous.closeRevisionByThreadKey[key] ||
        next.byThreadKey[key] === previous.byThreadKey[key]
      )
        return;
      const panel = next.byThreadKey[key];
      if (!panel?.isOpen) return;
      const selected = panel.surfaces.find((item) => item.id === panel.activeSurfaceId);
      if (!selected) return;
      if (workspaceActive && workspaceRef && !isBrowserWorkspaceRef(activeThreadRef)) {
        useRightPanelStore.getState().close(workspaceRef);
      }
      if (sourceActive && selected.kind === "preview") return;
      const pin = usePinnedBrowserStore.getState();
      if (pin.sourceThreadRef === sourceThreadRef) pin.unpin();
    });
  }, [activeThreadRef, presentation.overlayActive, sourceThreadRef, workspaceActive, workspaceRef]);

  // usePanelPresence 按对象引用判断变化，重复渲染时沿用同一份面板状态。
  const [stablePanelState, setStablePanelState] = useState(presentation.panelState);
  const panelState = samePinnedPanelState(stablePanelState, presentation.panelState)
    ? stablePanelState
    : presentation.panelState;
  if (panelState !== stablePanelState) {
    setStablePanelState(panelState);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pinned browser store once its source thread, permission, or last browser tab is gone
  useEffect(() => {
    if (!embedded && !poppedOut && presentation.shouldAutoUnpin) {
      usePinnedBrowserStore.getState().unpin();
    }
  }, [embedded, poppedOut, presentation.shouldAutoUnpin]);

  if (workspaceActive && workspaceRef) {
    return {
      sourceThreadRef: workspaceRef,
      overlayActive: true,
      panelState: workspacePanel,
      previewState: workspacePreviewState,
      canOperatePreview: workspaceAvailable,
      serverBrowser: false,
      isSourceActiveThread: false,
    };
  }

  return {
    sourceThreadRef,
    overlayActive: presentation.overlayActive,
    panelState,
    previewState: sourcePreviewState,
    canOperatePreview,
    serverBrowser,
    isSourceActiveThread: isSamePinnedThreadRef(sourceThreadRef, activeThreadRef),
  };
}

export function closePinnedOverlay(
  pinnedBrowser: PinnedBrowserHostState,
  activeRightPanelSurface: RightPanelSurface | null,
  autoShowFloatingPreview: boolean,
) {
  const sourceRef = pinnedBrowser.sourceThreadRef;
  const sameThread = pinnedBrowser.isSourceActiveThread;
  if (sourceRef && isBrowserWorkspaceRef(sourceRef)) {
    useRightPanelStore.getState().close(sourceRef);
    return;
  }
  usePinnedBrowserStore.getState().unpin();
  if (sameThread && sourceRef) {
    const source = panelSurfaceMiniPlayerSource(activeRightPanelSurface);
    if (source && (source.kind !== "browser" || getFloatBrowserOnClose())) {
      floatPanelSurfaceOnClose(sourceRef, source, {
        autoShowFloatingPreview,
        previewState: pinnedBrowser.previewState,
        deviceState: null,
      });
    }
    useRightPanelStore.getState().setMaximized(sourceRef, false);
    useRightPanelStore.getState().close(sourceRef);
  }
}
