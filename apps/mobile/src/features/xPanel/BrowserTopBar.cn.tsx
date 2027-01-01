import { plural, part, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AndroidAnchoredMenu } from "../../components/ui/AndroidAnchoredMenu.android";
import { AndroidHeaderIconButton } from "../../components/ui/AndroidScreenHeader.android";
import { AppText as Text } from "../../components/ui/AppText";
import { useToolbarLayout } from "../../components/ui/useToolbarLayout";
import { WorkspaceConnectionTitle } from "../home/WorkspaceConnectionTitle";
import { SharedSlotTitle } from "../layout/workspace/SharedSlotTitle";
import { useSidebarToggle } from "../layout/useSidebarToggle";
import { OPEN_IN_SYSTEM_BROWSER } from "./BrowserSheets.cn";
import { addressLabel } from "./xPanelChrome.cn";
import { isWebUrl } from "./xPanelLinks.cn";

export type BrowserMenuAction =
  | "back"
  | "forward"
  | "reload"
  | "bookmark"
  | "bookmarks"
  | "scripts"
  | "desktop"
  | "external";

/**
 * 浏览器面板自己的单行顶栏：切换列表、地址、标签数、AI 与「更多」。收起后只留状态栏底色，
 * 连接状态提示始终在。
 */
export function BrowserTopBar(props: {
  readonly collapsed: boolean;
  readonly url: string;
  /** 非 null 表示地址栏正在编辑。 */
  readonly address: string | null;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly bookmarked: boolean;
  readonly desktop: boolean;
  readonly tabCount: number;
  readonly onChangeAddress: (address: string | null) => void;
  readonly onSubmitAddress: () => void;
  readonly onShowTabs: () => void;
  readonly onShowAi: () => void;
  readonly onMenuAction: (action: BrowserMenuAction) => void;
  /** 手指碰了顶栏，或打开了「更多」（读屏、键盘打开时没有触摸事件）。 */
  readonly onHold: () => void;
  readonly onOpenEnvironments: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { paddingTop } = useToolbarLayout();
  const sidebarToggle = useSidebarToggle();
  const web = isWebUrl(props.url);
  const label = addressLabel(props.url);
  const [statusShown, setStatusShown] = useState(false);
  return (
    <View className="bg-header" style={{ paddingTop }}>
      {props.collapsed ? null : (
        <View
          className="min-h-13 flex-row items-center border-b border-header-border px-1 py-1"
          onTouchStart={props.onHold}
        >
          {sidebarToggle ? (
            <AndroidHeaderIconButton
              accessibilityLabel={sidebarToggle.accessibilityLabel}
              icon={sidebarToggle.icon}
              onPress={sidebarToggle.onPress}
            />
          ) : null}
          <SharedSlotTitle tab="x" compact />
          {props.address === null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Search or enter a URL`}
              accessibilityValue={{ text: label }}
              onPress={() => props.onChangeAddress(props.url)}
              className="mx-1 min-h-[44px] min-w-0 flex-1 justify-center rounded-full bg-secondary px-3 active:opacity-75"
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="head"
                className={label ? "text-sm text-foreground" : "text-sm text-foreground-muted"}
              >
                {label || gt`Search or enter a URL`}
              </Text>
            </Pressable>
          ) : (
            <TextInput
              autoFocus
              selectTextOnFocus
              value={props.address}
              onBlur={() => props.onChangeAddress(null)}
              onChangeText={props.onChangeAddress}
              onSubmitEditing={props.onSubmitAddress}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              placeholder={gt`Search or enter a URL`}
              numberOfLines={1}
              className="mx-1 min-h-[44px] min-w-0 flex-1 rounded-full bg-secondary px-3 py-0 text-sm text-foreground"
            />
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`${plural(
              { count: props.tabCount },
              {
                one: part`Tabs, ${{ count: props.tabCount }} tab`,
                other: part`Tabs, ${{ count: props.tabCount }} tabs`,
              },
            )}`}
            onPress={props.onShowTabs}
            className="size-[44px] items-center justify-center active:opacity-75"
          >
            <View className="h-7 min-w-7 items-center justify-center rounded-md border-2 border-foreground px-1">
              <Text className="text-xs font-semibold text-foreground">{props.tabCount}</Text>
            </View>
          </Pressable>
          <AndroidHeaderIconButton
            accessibilityLabel="AI"
            icon="robot"
            disabled={!web}
            onPress={props.onShowAi}
          />
          <AndroidAnchoredMenu
            actions={[
              { id: "back", title: gt`Go back`, attributes: { disabled: !props.canGoBack } },
              {
                id: "forward",
                title: gt`Go forward`,
                attributes: { disabled: !props.canGoForward },
              },
              { id: "reload", title: gt`Reload` },
              {
                id: "bookmark",
                title: props.bookmarked ? gt`Remove bookmark` : gt`Bookmark this page`,
                attributes: { disabled: !web },
              },
              { id: "bookmarks", title: gt`Bookmarks` },
              { id: "scripts", title: gt`Userscripts` },
              {
                id: "desktop",
                title: props.desktop ? gt`Request mobile site` : gt`Request desktop site`,
              },
              { id: "external", title: m(OPEN_IN_SYSTEM_BROWSER) },
            ]}
            onPressAction={({ nativeEvent }) =>
              props.onMenuAction(nativeEvent.event as BrowserMenuAction)
            }
          >
            {(open) => (
              <AndroidHeaderIconButton
                accessibilityLabel={gt({ context: "more browser actions" })`More`}
                icon="ellipsis"
                onPress={() => {
                  props.onHold();
                  open();
                }}
              />
            )}
          </AndroidAnchoredMenu>
        </View>
      )}
      {/* 连上时这里不占高度；出现状态时上下留白，点按区够大。 */}
      <Pressable
        accessible={false}
        onPress={props.onOpenEnvironments}
        className={statusShown ? "px-4 py-3" : "px-4"}
      >
        <View onLayout={({ nativeEvent }) => setStatusShown(nativeEvent.layout.height > 0)}>
          <WorkspaceConnectionTitle brand={null} onPress={props.onOpenEnvironments} />
        </View>
      </Pressable>
    </View>
  );
}
