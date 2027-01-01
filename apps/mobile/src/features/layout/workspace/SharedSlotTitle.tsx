import { msg, useGT, useMessages } from "gt-react-native";
import { Platform, Pressable } from "react-native";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mobilePreferencesAtom } from "../../../state/preferences";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Menu } from "../../../components/ui/Menu";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import type { SharedSlotTab } from "./navigation-tab-order";
import { isXPanelSlotTab, X_PANEL_TAB_LABELS, type XPanelTab } from "../../xPanel/xPanelTab.cn";
import { sharedSlotMenuHidden } from "../../xPanel/xPanelNavigation.cn";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";

const TITLES = {
  ...X_PANEL_TAB_LABELS,
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "screen title, list of issues" })`Issues`,
} as const;

/** The header title of the tab pull requests and issues share: names the list and switches it. */
export function SharedSlotTitle(props: {
  readonly tab: SharedSlotTab | XPanelTab;
  /** fork: only an icon and the chevron, for the browser panel's one-row bar. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const selectTab = useSelectWorkspaceTab();
  const { scale } = useAndroidControlSizing();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const hidden = sharedSlotMenuHidden(
    AsyncResult.isSuccess(preferences) ? preferences.value.hiddenNavigationTabs : undefined,
  );
  const title = props.compact ? (
    <SymbolView
      name="globe"
      size={Math.round(22 * scale)}
      tintColorClassName="accent-header-foreground"
      type="monochrome"
    />
  ) : (
    <Text
      allowFontScaling={Platform.OS === "ios"}
      maxFontSizeMultiplier={1.4}
      numberOfLines={1}
      className="font-t3-bold text-foreground"
      style={{ fontSize: 20 * scale, letterSpacing: -0.4 * scale }}
    >
      {messages(TITLES[props.tab])}
    </Text>
  );
  if (Object.keys(TITLES).filter((id) => !hidden.includes(id)).length < 2) {
    return props.compact ? null : title;
  }
  return (
    <Menu
      actions={Object.entries(TITLES)
        .filter(([id]) => !hidden.includes(id))
        .map(([id, title]) => ({
          id,
          title: messages(title),
          state: id === props.tab ? ("on" as const) : ("off" as const),
        }))}
      onPressAction={({ nativeEvent }) => {
        const id = nativeEvent.event;
        if (isXPanelSlotTab(id) && id !== props.tab) selectTab(id);
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ list: messages(TITLES[props.tab]) }}, switch list`}
        hitSlop={8}
        className={
          props.compact
            ? "min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1"
            : "flex-row items-center gap-1.5"
        }
      >
        {title}
        <SymbolView
          name="chevron.down"
          size={Math.round(12 * scale)}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
          weight="semibold"
        />
      </Pressable>
    </Menu>
  );
}
