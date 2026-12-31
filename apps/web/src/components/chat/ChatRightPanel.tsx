import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { flipWorkspaceTabSetting } from "../../browser/workspace/browserWorkspace.cn";
import { isBrowserWorkspaceRef } from "../../browser/workspace/browserWorkspaceOwner.cn";
import { useBrowserWorkspaceStore } from "../../browser/workspace/browserWorkspaceStore.cn";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useThreadPreviewState } from "../../previewStateStore";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";

type ChatRightPanelProps = Omit<
  RightPanelTabsProps,
  | "mode"
  | "inlineSize"
  | "maximized"
  | "previewSessions"
  | "desktopByTabId"
  | "previewRuntimeTabId"
  | "widthStorageKey"
> & {
  readonly threadRef: ScopedThreadRef;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/**
 * The right panel, inline beside the chat column or as a sheet on narrow
 * layouts. Resize drag width and browser preview session state live here rather
 * than in ChatView so frequent updates stay localized to the panel.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    threadRef,
    sheet,
    workspaceLayoutElement,
    widthStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const inlineSize = usePreviewPanelInlineSize({
    container: workspaceLayoutElement,
    widthStorageKey,
  });
  const previewState = useThreadPreviewState(threadRef);
  const workspaceTabs = useBrowserWorkspaceStore((state) =>
    isBrowserWorkspaceRef(threadRef)
      ? state.environments[threadRef.environmentId]?.tabs
      : undefined,
  );
  const pinnedIds = new Set(
    workspaceTabs?.filter((tab) => tab.pinned).map((tab) => `browser:${tab.id}`),
  );
  const surfaces =
    pinnedIds.size === 0
      ? tabs.surfaces
      : tabs.surfaces.toSorted((a, b) => Number(pinnedIds.has(b.id)) - Number(pinnedIds.has(a.id)));
  const workspaceOptions =
    workspaceTabs === undefined
      ? {}
      : {
          workspaceTabs,
          onWorkspaceTabSetting: (tabId: string, field: "pinned" | "keepRunning") =>
            flipWorkspaceTabSetting(threadRef, tabId, field),
        };
  const resolvePreviewRuntimeTabId = (tabId: string) =>
    previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId);
  if (!sheet) {
    return (
      <RightPanelTabs
        {...tabs}
        {...workspaceOptions}
        surfaces={surfaces}
        mode="inline"
        maximized={maximized}
        inlineSize={inlineSize}
        previewSessions={previewState.sessions}
        desktopByTabId={previewState.desktopByTabId}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    );
  }
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      <RightPanelTabs
        {...tabs}
        {...workspaceOptions}
        surfaces={surfaces}
        mode="sheet"
        inlineSize={inlineSize}
        layoutControls={layoutControls}
        previewSessions={previewState.sessions}
        desktopByTabId={previewState.desktopByTabId}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    </RightPanelSheet>
  );
}
