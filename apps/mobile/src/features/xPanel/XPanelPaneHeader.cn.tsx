/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { IconButton } from "../../components/ui/IconButton";
import { Menu } from "../../components/ui/Menu";
import { SharedSlotTitle } from "../layout/workspace/SharedSlotTitle";
import { xPanelMenu, type XPanelHeaderProps, type XPanelMenuAction } from "./xPanelHeader.cn.types";

/** 分屏时浏览器列自己的动作行：原生导航栏横跨两列，放不下按列分开的按钮。 */
export function XPanelPaneHeader(
  props: XPanelHeaderProps & { readonly onFullBrowser: () => void },
) {
  return (
    <View className="flex-row items-center justify-end border-b border-border px-2">
      <IconButton
        accessibilityLabel="整屏浏览器"
        icon="arrow.up.left.and.arrow.down.right"
        onPress={props.onFullBrowser}
      />
      {/* 分屏没有原生标题：和拉取请求、问题共用一格的下拉放在这里。 */}
      <View className="min-w-0 flex-1 items-start px-2">
        <SharedSlotTitle tab="x" />
      </View>
      <IconButton
        accessibilityLabel={props.bookmarked ? "取消收藏" : "收藏此页"}
        icon={props.bookmarked ? "star.fill" : "star"}
        disabled={!props.web}
        onPress={props.onToggleBookmark}
      />
      <IconButton
        accessibilityLabel="AI"
        icon="brain"
        disabled={!props.web}
        onPress={props.onOpenAi}
      />
      <Menu
        actions={xPanelMenu(props.desktop).map(({ id, title }) => ({ id, title }))}
        onPressAction={({ nativeEvent }) => props.onMenu(nativeEvent.event as XPanelMenuAction)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="更多"
          className="size-12 items-center justify-center active:opacity-60"
        >
          <SymbolView name="ellipsis" size={24} tintColorClassName="accent-foreground" />
        </Pressable>
      </Menu>
    </View>
  );
}
