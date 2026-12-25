import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent } from "react";
import { Keyboard } from "react-native";

import {
  dispatchRootStackReset,
  rootStackState,
  type RootStackNavigation,
} from "../../lib/root-stack-reset";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { workspaceRoutesOf } from "../layout/workspace-overlay-routes";
import type { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import type { WorkspaceTab } from "../layout/workspace/workspace-tabs-state";
import { X_PANEL_AVAILABLE } from "./xPanelAvailable.cn";
import { revealSplitBrowser } from "./splitStore.cn";
import { isXPanelHidden } from "./xPanelNavigation.cn";
import { registerXPanelNavigator, setXPanelReturnHandler } from "./xPanelOpenChannel.cn";

type WorkspaceTabControls = ReturnType<typeof useWorkspaceTabControls>;
type OpenWorkspaceTab = (
  tab: WorkspaceTab | "settings",
  options?: { readonly columns?: boolean; readonly dismissOverlays?: boolean },
) => void;

/** 在根布局登记外部链接切换到内置浏览器 tab 的能力，并记住原页面供返回键退回。 */
export function useXPanelLinkNavigator(input: {
  readonly navigation: RootStackNavigation;
  readonly workspace: WorkspaceTabControls;
  readonly openWorkspaceTab: OpenWorkspaceTab;
}): void {
  const openXPanelTab = useEffectEvent(() => {
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
    if (isXPanelHidden(saved?.hiddenNavigationTabs)) return false;
    const state = rootStackState(input.navigation);
    const { workspace } = input;
    if (!state || !workspace) return false;
    const prevTab = appAtomRegistry.get(workspace.stateAtom).selectedTab;
    if (prevTab !== "x") {
      const { workspace: prevRoutes } = workspaceRoutesOf(state.routes.slice(0, state.index + 1));
      const detailRoutes = prevRoutes
        .filter((route) => route.name !== "Home")
        .map((route) => ({ name: route.name, params: route.params }));
      setXPanelReturnHandler(() => {
        const currentState = rootStackState(input.navigation);
        if (!currentState) return false;
        workspace.dispatch({ type: "select", tab: prevTab });
        if (detailRoutes.length > 0) {
          const home = currentState.routes.find((route) => route.name === "Home") ?? {
            name: "Home",
          };
          const routes = [home, ...detailRoutes];
          dispatchRootStackReset(input.navigation, currentState, {
            ...currentState,
            routes,
            index: routes.length - 1,
          });
        }
        return true;
      });
    }
    Keyboard.dismiss();
    revealSplitBrowser();
    input.openWorkspaceTab("x", { dismissOverlays: true });
    workspace.dispatch({ type: "select", tab: "x" });
    return true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the workspace switcher so session web links can open the in-app browser tab
  useEffect(() => {
    if (!X_PANEL_AVAILABLE) return;
    return registerXPanelNavigator(() => openXPanelTab());
  }, []);
}
