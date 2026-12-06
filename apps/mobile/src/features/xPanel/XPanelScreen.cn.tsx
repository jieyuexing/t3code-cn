import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppBar } from "../../components/ui/AppBar";
import { useHardwareBack } from "../../lib/backHandler";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { WorkspaceConnectionTitle } from "../home/WorkspaceConnectionTitle";
import { SharedSlotTitle } from "../layout/workspace/SharedSlotTitle";
import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { openSettings } from "../settings/settings-navigation";
import { X_PANEL_HOME_URL, xPanelAllowsLoad, xPanelNewWindowAction } from "./xPanelLinks.cn";

/** 安卓底部第二格的 X：嵌入 x.com，登录态存在系统 WebView 的 cookie 与本地存储里。 */
export function XPanelScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // KeyboardProvider 让窗口不随键盘缩小，登录框要自己让出键盘高度。
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const webView = useRef<WebView<object>>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [url, setUrl] = useState(X_PANEL_HOME_URL);
  const selectTab = useSelectWorkspaceTab();
  const threadsEnabled = useEnabledNavigationTabs().includes("threads");
  // 根屏对 X 让出返回键：先网页后退，退到头再回聊天。
  useHardwareBack(canGoBack || threadsEnabled, () => {
    if (canGoBack) webView.current?.goBack();
    else selectTab("threads");
    return true;
  });
  return (
    <View
      className="flex-1 bg-screen"
      style={{ paddingBottom: Math.max(insets.bottom, keyboardHeight) }}
    >
      <AppBar
        title="X"
        titleContent={
          <WorkspaceConnectionTitle
            grow
            onPress={() => openSettings(navigation, "SettingsEnvironments")}
            brand={<SharedSlotTitle tab="x" />}
          />
        }
        actions={[
          {
            accessibilityLabel: gt`Refresh`,
            icon: "arrow.clockwise",
            overflowOnly: true,
            onPress: () => webView.current?.reload(),
          },
          {
            accessibilityLabel: gt`Open in browser`,
            icon: "safari",
            overflowOnly: true,
            onPress: () => void tryOpenExternalUrl(url),
          },
        ]}
      />
      <WebView
        ref={webView}
        style={{ flex: 1 }}
        source={{ uri: X_PANEL_HOME_URL }}
        // 不在白名单的地址库会直接交给系统打开（会拉起 X 客户端），所以放开后自己判断。
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={(request) => xPanelAllowsLoad(request.url)}
        onOpenWindow={({ nativeEvent }) => {
          const target = nativeEvent.targetUrl;
          const action = xPanelNewWindowAction(target);
          if (action === "external") void tryOpenExternalUrl(target);
          else if (action === "panel")
            webView.current?.injectJavaScript(
              `window.location.assign(${JSON.stringify(target)});true;`,
            );
        }}
        onNavigationStateChange={(state) => {
          setCanGoBack(state.canGoBack);
          setUrl(state.url);
        }}
        thirdPartyCookiesEnabled
        sharedCookiesEnabled
        domStorageEnabled
        decelerationRate={webViewDecelerationRate}
      />
    </View>
  );
}
