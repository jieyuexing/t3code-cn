# 会话实况镜头（服务端）

用户 12-28「在 t3里面加一个移动端网络摄像头的模式」「手机当 Agent 的眼睛， 可以录制一段时间」「集成在 t3 会话里」。手机往所在会话传画面，Agent 只能用 `camera_look` / `camera_recording` 读本会话，不能远程开镜头。

录制帧在状态目录 `live-camera/`，7 天后清理。Agent 读过的帧另按工具图片的通用机制留在线程历史里，不随它清理。

## 同步上游时

自有代码都在 `*.cn.*` 文件里，上游文件只有这几处接线：

- `McpHttpServer.ts`：`registerImageTool` 末尾可选的 `toResult`、`registerLiveCameraTools`、`layerLiveCameraToolkit` 并进 `layerTools`。
- `t3McpToolPresentation.ts`：两个工具的文案。
- `agentContextBudget.cn.json`：两个工具多出的清单字节数。

路由（`cnRoutes.cn.ts`）和工具各自 `provide(LiveCamera.layer)`，靠 layer 记忆化拿到同一个实例。两边要留在同一个 `HttpRouter.serve` 里，否则工具看不到手机传来的画面。
