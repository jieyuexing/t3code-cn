import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useStableCallback } from "~/hooks/useStableCallback";

export function useSidebarViewNavigation({
  navigate,
  routeThreadKey,
  readRouteThreadKey,
  remember,
  resetSidebar,
}: {
  readonly navigate: (ref: ScopedThreadRef) => Promise<unknown>;
  readonly routeThreadKey: string | null;
  readonly readRouteThreadKey: () => string | null;
  readonly remember: (ref: ScopedThreadRef) => void;
  readonly resetSidebar: () => void;
}) {
  const navigateToThread = useStableCallback((threadRef: ScopedThreadRef) => {
    void navigate(threadRef).then(
      () => {
        if (readRouteThreadKey() === scopedThreadKey(threadRef)) remember(threadRef);
      },
      () => {},
    );
  });

  const switchSidebarView = useStableCallback((restore: ScopedThreadRef | null) => {
    resetSidebar();
    if (restore !== null && scopedThreadKey(restore) !== routeThreadKey) void navigate(restore);
  });

  return { navigateToThread, switchSidebarView };
}
