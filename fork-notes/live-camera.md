# 会话实况镜头

用户 12-28「在 t3里面加一个移动端网络摄像头的模式」「手机当 Agent 的眼睛， 可以录制一段时间」「集成在 t3 会话里」「主要就是方便我们以后录制一些视频 不用来回传文件了 并且通过手机摄像头录视频也方便 Agent 也能立马的看见」。录像文件是主要成果，每秒抽帧是辅助。

在会话输入框的「+」里打开「实况镜头」，手机每秒送一帧给会话所在的电脑，Agent 用 `camera_look` / `camera_recording` 读本会话的画面，不能远程开镜头。还可以在手机上录一段带声音的 mp4，停止后进输入框并立刻传到电脑，由用户自己发送。只做安卓，iOS 不显示入口。

## 现行做法

**界面**（`apps/mobile/src/features/liveCamera/`）

- `LiveCameraLayout` 把画面固定在会话标题下，消息和输入框在剩下的高度里排版。画面高为宽的 3/4；键盘弹出时先缩画面，留出一条消息和完整输入框（`liveCameraMetrics.cn.ts`）。
- 每秒变化的状态只在 `LiveCameraPanel` 里订阅，不让整个会话跟着重渲染。
- 左上角文字只写实际状态：3 秒内有画面送达才写「Agent 可以看到」。
- 取景显示整幅画面，两侧留黑，不裁边，用户看到的范围就是 Agent 收到的范围。前镜头的取景左右镜像，送出的帧不镜像。
- 用户点的操作失败弹窗说明；镜头自己断掉的原因写在画面位置，可以关掉或重新打开。
- 文案不能写「画面不保存」，见「留存范围」。

**状态机**（`liveCameraSession.cn.ts`）

- 全 App 同时只有一个实况。JS 每秒向原生要一帧，上一帧没送完就跳过，不排队。
- 退后台、锁屏和离开会话都会关掉镜头。退后台由原生层按 Activity 的 `onStop` 停，不依赖 JS；权限弹窗不会触发。
- 电脑收到第一帧后才能开录。时长上限取服务端给的（600 秒）和当前连接的较小者，由手机计时停止，左上角显示实际上限。
- 录制中断网，手机照常录到用户停止、到时长或到大小上限，左上角写「连接中断」；恢复后画面自动续上，录完是完整的一段。电脑那边的抽帧录制在断流 10 秒后收尾且不续，断网之后的内容以 mp4 为准。
- 电脑答 401、403、409，或退后台、离开会话、相机被收走，立即停止并保留已录部分。重连途中会话权限会短暂读不到，所以权限只管菜单入口，面板不跟着卸掉。
- 片段认会话不认屏幕：由 `liveCameraClips.cn.ts` 放进录制时所在会话的草稿，插在光标处、不替换选中的文字，放好后删缓存原件。附件已满时留在画面位置，可以重试。
- 相机和麦克风有占用登记（`captureLease.cn.ts`），拍照、听写和实况后开的一方报错。

**录像规格**（`recordingLimits`）

| 连接                                  | 画质       | 单段最长 |
| ------------------------------------- | ---------- | -------- |
| 直连（附件上限大于 50 MB，现为 2 GB） | 优先 1080p | 600 秒   |
| 经中继（附件上限 50 MB）              | 720p       | 180 秒   |

- 连接方式只看环境能力里的 `maxUploadBytes`，它已按直连算好，不另判断网络。
- 码率按「附件上限装得下整段」计算，1080p 封顶 10 Mbps，720p 封顶 4 Mbps。1080p 录满 600 秒约 750 MB。
- 上传走 App 现有的草稿附件队列：进输入框就开始传，进度、失败重试和断网续传都是原有表现。没发送时文件在电脑的 `attachments/pending-*.mp4`，发送后 Agent 会收到文件名和路径。
- 文件名是开始录制的时间，如 `实况-20261228-164205.mp4`。带秒，免得同一分钟的两段重名、复制时互相覆盖。

**原生模块**（`apps/mobile/modules/t3-live-camera-cn`）

- 自写是因为 `expo-camera` 录像时取不到帧，连续拍照又会触发部分机型关不掉的快门声。模块直接用 CameraX，版本跟 `expo-camera` 一致，两者共用同一个 `ProcessCameraProvider`，升级时一起改。
- 三路统一 16:9；CameraX 默认的 4:3 会把帧降到 640×480。平时只绑预览和采帧，开录才挂录像。
- 1080p 开不了三路就退到 720p 三路；还不行就停掉采帧、只录像，录完接回（`framesPaused`），画面上写明 Agent 暂时看不到。
- 有画面写进文件才算开始录制。CameraX 的开始事件早于第一帧，按它计时，手机卡顿时马上停止会什么都留不下。

**服务端**

- 路由 `/api/cn/live-camera`（`liveCameraHttp.cn.ts`）与工具（`toolkits/liveCamera/`）各自 `provide(LiveCamera.layer)`，靠 layer 记忆化拿到同一个实例。两边要留在同一个 `HttpRouter.serve` 里，否则工具看不到手机传来的画面。
- 开始录制就建目录。最近一段没有画面时，`camera_recording` 直接说明，不退回更早的录像。

## 留存范围

- 录制期间送到电脑的帧在状态目录 `live-camera/`，7 天后清理。
- Agent 读过的帧按工具图片的通用机制留在会话历史里，不随它清理。
- mp4 按普通视频附件处理。已上传但一直没发送的，电脑在 24 小时后清掉（`attachmentStore.ts` 的现有规则），手机草稿里的那份还在，发送时重新上传；要长期留的录像发送后让 Agent 存进项目。

## 局限

- 音频编码由 CameraX 按手机的媒体配置选，App 指定不了。真机多为 AAC；模拟器默认是 AMR，录出来浏览器可能放不出声音。
- 录像先写缓存再复制进附件目录，那一刻手机要有两份的空间；放好后只留一份。
- 录制中途麦克风被系统静音或抢走时，画面仍保留。
- 开不了三路的手机录制时，电脑那边没有这一段的画面，只有 mp4 是完整的。
- 正在编辑排队消息时录完，片段进会话的普通草稿，不进那条排队消息。
- 没放进输入框的片段只记在内存里，App 被杀后不再提示。
- 真机的发热、耗电、延迟、快门声和三路兼容性没有验证。

## 上游接线

同步上游时这些文件冲突就取上游，再补回接线。其余代码都在 `*.cn.*` 文件和原生模块里。

| 文件                                                            | 改动                                                                                                |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `apps/mobile/src/features/threads/ThreadDetailScreen.tsx`       | 正文外包 `LiveCameraLayout`，上报输入框高度                                                         |
| `apps/mobile/src/features/threads/ThreadComposer.tsx`           | 把打开实况的函数传给「+」菜单                                                                       |
| `apps/mobile/src/features/threads/ComposerAttachmentButton.tsx` | 「拍照」后加「实况镜头」；拍照外包 `captureWithCamera`                                              |
| `apps/mobile/src/features/voice-input/VoiceInputProvider.tsx`   | 听写录音时占用麦克风，释放录音时放开                                                                |
| `apps/server/src/mcp/McpHttpServer.ts`                          | `registerImageTool` 末尾可选的 `toResult`、`registerLiveCameraTools`、并入 `layerLiveCameraToolkit` |
| `t3McpToolPresentation.ts`                                      | 两个工具的文案                                                                                      |
| `agentContextBudget.cn.json`、`translations-cn/*.json`          | 工具清单多出的字节数；界面文案                                                                      |

## 撤回

删 `apps/mobile/modules/t3-live-camera-cn/`、`apps/mobile/src/features/liveCamera/`、`apps/server/src/liveCamera/`、`toolkits/liveCamera/` 与 `liveCameraHttp.cn.ts`，去掉上表接线和 `cnRoutes.cn.ts` 里的路由，再跑 `vp run i18n:generate` 清掉文案。`browserHub.cn.ts` 的 `bytes`、`headers`、`query` 可留可删。电脑上已存的帧在状态目录 `live-camera/`，确认不要后手动删。
