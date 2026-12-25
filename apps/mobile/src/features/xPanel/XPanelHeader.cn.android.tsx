/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useNavigation } from "@react-navigation/native";
import { View } from "react-native";

import { AndroidAnchoredMenu } from "../../components/ui/AndroidAnchoredMenu.android";
import { AndroidHeaderIconButton } from "../../components/ui/AndroidScreenHeader.android";
import { AppBar } from "../../components/ui/AppBar";
import { WorkspaceConnectionTitle } from "../home/WorkspaceConnectionTitle";
import { SharedSlotTitle } from "../layout/workspace/SharedSlotTitle";
import { openSettings } from "../settings/settings-navigation";
import { xPanelMenu, type XPanelHeaderProps, type XPanelMenuAction } from "./xPanelHeader.cn.types";

// 共享顶栏尾部留两个 48dp 空槽，顶栏三个按钮多出的一格从标题区让出。
const BAR_EXTRA_ACTION_WIDTH = 48;

export function XPanelHeader(props: XPanelHeaderProps) {
  const navigation = useNavigation();
  return (
    <AppBar
      title="浏览器"
      titleContent={
        // 标题用 grow（flex: 1），包裹层也要 flex: 1，否则在不定高的父级里塌成 0 高。
        <View style={{ flex: 1, paddingRight: BAR_EXTRA_ACTION_WIDTH }}>
          <WorkspaceConnectionTitle
            grow
            onPress={() => openSettings(navigation, "SettingsEnvironments")}
            brand={<SharedSlotTitle tab="x" />}
          />
        </View>
      }
      // 安卓共享顶栏不接 actions，按钮由这里自己画；它叠在栏尾，比两个空槽多占一格。
      trailing={
        <>
          <AndroidHeaderIconButton
            accessibilityLabel={props.bookmarked ? "取消收藏" : "收藏此页"}
            icon={props.bookmarked ? "star.fill" : "star"}
            disabled={!props.web}
            onPress={props.onToggleBookmark}
          />
          <AndroidHeaderIconButton
            accessibilityLabel="AI"
            icon="robot"
            disabled={!props.web}
            onPress={props.onOpenAi}
          />
          <AndroidAnchoredMenu
            actions={[...xPanelMenu(props.desktop)]}
            onPressAction={({ nativeEvent }) => props.onMenu(nativeEvent.event as XPanelMenuAction)}
          >
            {(open) => (
              <AndroidHeaderIconButton accessibilityLabel="更多" icon="ellipsis" onPress={open} />
            )}
          </AndroidAnchoredMenu>
        </>
      }
    />
  );
}
