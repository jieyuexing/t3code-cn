// fork：把实况镜头放在会话标题与会话内容之间，会话内容按剩下的高度排版。
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { createContext, type ReactNode, use, useState } from "react";
import { KeyboardController } from "react-native-keyboard-controller";
import { View } from "react-native";

import { LiveCameraPanel } from "./LiveCameraPanel.cn";
import { liveCameraSupported, openLiveCamera } from "./useLiveCamera.cn";

const LiveCameraLayoutContext = createContext<{
  /** 这个会话不能开实况时为 null，菜单里不显示入口。 */
  readonly open: (() => void) | null;
  readonly setComposerHeight: (height: number) => void;
}>({ open: null, setComposerHeight: () => {} });

export const useLiveCameraLayout = () => use(LiveCameraLayoutContext);

export function LiveCameraLayout(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** 只管菜单入口；开着的实况由电脑的答复决定停不停。 */
  readonly enabled: boolean;
  readonly serverConfig: ServerConfig | null;
  readonly children: ReactNode;
}) {
  const { environmentId, threadId } = props;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [composerHeight, setComposerHeight] = useState(0);
  const open = () => {
    void KeyboardController.dismiss();
    void openLiveCamera({ environmentId, threadId });
  };
  if (!liveCameraSupported) return props.children;
  return (
    <LiveCameraLayoutContext value={{ open: props.enabled ? open : null, setComposerHeight }}>
      <View
        className="flex-1"
        onLayout={({ nativeEvent: { layout } }) =>
          setSize({ width: Math.round(layout.width), height: Math.round(layout.height) })
        }
      >
        {/* 重连途中权限会短暂读不到，面板不能跟着卸掉，否则录制会被当成离开会话停掉。 */}
        <LiveCameraPanel
          environmentId={environmentId}
          threadId={threadId}
          maxVideoBytes={
            props.serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes
          }
          composerHeight={composerHeight}
          {...size}
        />
        <View className="flex-1">{props.children}</View>
      </View>
    </LiveCameraLayoutContext>
  );
}
