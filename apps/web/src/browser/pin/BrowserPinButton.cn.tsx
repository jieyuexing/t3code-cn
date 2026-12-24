import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Pin } from "lucide-react";

import { isPseudoPanelRef } from "~/browser/mode/browserMode.logic.cn";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { isPreviewSupportedInRuntime } from "~/previewStateStore";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";

import { isSamePinnedThreadRef, usePinnedBrowserStore } from "./pinnedBrowserStore.cn";

export function BrowserPinButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null | undefined;
}) {
  const ownerWindow = useOwnerWindow();
  const desktopSupported = isPreviewSupportedInRuntime();
  const prefersPlanSidebarSheet = useRightPanelSheetLayout();
  const hostRef = rightPanelHostRef(props.threadRef);
  const pinnedSourceRef = usePinnedBrowserStore((state) => state.sourceThreadRef);
  const toggle = usePinnedBrowserStore((state) => state.toggle);
  const maximized = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, hostRef).maximized === true,
  );

  if (!desktopSupported || ownerWindow !== window || isPseudoPanelRef(props.threadRef)) {
    return null;
  }

  const pinned = isSamePinnedThreadRef(pinnedSourceRef, hostRef);
  const narrowSheet = prefersPlanSidebarSheet && !maximized;
  const disabled = !pinned && (narrowSheet || !props.tabId);
  const label = pinned
    ? narrowSheet
      ? "取消固定到窗口（窄屏下已暂停）"
      : "取消固定到窗口"
    : narrowSheet
      ? "窄屏抽屉下暂不可固定，加宽窗口后可用"
      : !props.tabId
        ? "打开网页标签后可固定"
        : "固定到窗口（切换会话时保持显示）";

  const handleClick = () => {
    if (!disabled) toggle(hostRef);
  };

  if (disabled) {
    return (
      <SharedTooltipTrigger render={<span className="inline-flex" />} label={label}>
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          disabled
          aria-label={label}
          data-browser-pin-toggle
        >
          <Pin />
        </Button>
      </SharedTooltipTrigger>
    );
  }

  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={pinned ? "secondary" : "ghost"}
          size="icon-xs"
          type="button"
          aria-label={label}
          aria-pressed={pinned}
          data-browser-pin-toggle
          onClick={handleClick}
        />
      }
      label={label}
    >
      <Pin className={cn(pinned && "text-primary")} />
    </SharedTooltipTrigger>
  );
}
