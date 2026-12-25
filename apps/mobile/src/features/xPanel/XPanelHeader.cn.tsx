/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { AppBar } from "../../components/ui/AppBar";
import { XPanelPaneHeader } from "./XPanelPaneHeader.cn";
import { xPanelMenu, type XPanelHeaderProps } from "./xPanelHeader.cn.types";

/** iOS 与单测的顶栏：标题由工作区根屏画，按钮交给原生导航栏。安卓用 XPanelHeader.cn.android.tsx。 */
export function XPanelHeader(props: XPanelHeaderProps) {
  if (props.onFullBrowser) {
    return <XPanelPaneHeader {...props} onFullBrowser={props.onFullBrowser} />;
  }
  return (
    <AppBar
      title="浏览器"
      actions={[
        ...(props.onSplit
          ? [
              {
                accessibilityLabel: "分屏",
                icon: "square.split.2x1" as const,
                onPress: props.onSplit,
              },
            ]
          : []),
        {
          accessibilityLabel: props.bookmarked ? "取消收藏" : "收藏此页",
          icon: props.bookmarked ? "star.fill" : "star",
          disabled: !props.web,
          onPress: props.onToggleBookmark,
        },
        {
          accessibilityLabel: "AI",
          icon: "brain",
          disabled: !props.web,
          onPress: props.onOpenAi,
        },
      ]}
      menus={[
        {
          title: "更多",
          icon: "ellipsis",
          items: xPanelMenu(props.desktop).map((item) => ({
            ...item,
            onPress: () => props.onMenu(item.id),
          })),
        },
      ]}
    />
  );
}
