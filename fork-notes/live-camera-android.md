# 会话实况镜头（安卓采集端）

手机当 Agent 的眼睛：在一个会话里打开实况后，手机每秒送一帧 JPEG 给会话所在的电脑，同时可以在本地录一段带声音的 720p mp4。本文只写安卓采集端的现行结构；界面还没有接；服务端路由 `/api/cn/live-camera` 与 Agent 工具见 `live-camera.md`。

## 为什么自写原生模块

- `expo-camera` 的拍照和录像是互斥模式：录像时只绑预览和录像两路，取不到帧；也没有把帧交给 JS 的接口。
- 连续调用 `takePictureAsync` 走的是拍照管线，部分机型和地区由系统强制播放快门声，App 关不掉。采帧走 `ImageAnalysis`，不经过拍照，没有快门动作。
- 所以 `apps/mobile/modules/t3-live-camera-cn` 直接用 CameraX（版本跟 `expo-camera`，两者共用同一个 `ProcessCameraProvider`，升级时一起改）。

## 三路同开

- 三路统一 16:9。CameraX 默认偏向 4:3，会把送出的帧降到 640×480。
- 平时只绑「预览 + 采帧」，任何级别的相机都保证能同开，也比常挂录像一路省电。开录时才挂上录像，录完解绑。
- 硬件级别在 `FULL` 及以下的手机开三路时，CameraX 会把预览和录像并成一路再用 GPU 复制（stream sharing），能用，但更费电。
- 仍开不了三路的手机，绑定时会抛 `IllegalArgumentException`。这时录制期间停掉采帧、录完接回，状态里 `framesPaused` 为真。这类手机录制期间电脑收不到帧，10 秒后电脑那边的录制先收尾，只有本地 mp4 是完整的；录完送来的下一帧会接上实况。

## 文件

都在 `apps/mobile/src/features/liveCamera/`：

- `useLiveCamera.cn.ts`：界面接口。开始、停止、切镜头、开始录、停止录、取走片段，以及状态与错误码。文案由界面按错误码写。
- `liveCameraSession.cn.ts`：状态机，全 App 同时只有一个实况，配单测。JS 每秒向原生要一帧，上一帧没送完就跳过，不排队。
- `liveCameraUplink.cn.ts`：按两端约定发请求，经 `xPanel/browserHub.cn.ts` 的 `hubRequest` 用 App 现有的环境连接鉴权。
- `nativeLiveCamera.cn.ts`：原生模块入口与取景画面 `LiveCameraPreview`。
- `captureLease.cn.ts`、`captureBusyAlert.cn.ts`：相机和麦克风的占用登记，后开的一方报错。

## 接界面时要知道的

- 电脑收到第一帧后才能开录（`uplink` 为 `online`），否则报 `offline`。
- 录制中断流约 9 秒，手机停掉本地录制并报 `recording-interrupted`，已录部分照样进 `clips`；网络恢复后画面自动续上，录制要重新点。
- 180 秒由手机计时停止，电脑不通知。
- 文案不能写「画面不保存」：Agent 看过的帧会进会话历史。
- 取景画面最好在开录前挂好。录制途中挂上或拿掉会让相机重新配置；模拟器上录制没断，真机未验。
- 停止后取景画面会停在最后一帧，界面要按 `phase` 把它收起，免得看着像还开着。
- 录好的片段留在 `clips` 里，离开会话或退后台时录到的那段也在。界面把文件交给现有视频附件流程后调用 `takeClip`，之后文件归界面删除；没取走的留在 App 缓存目录。
- 文件大小不超过当前连接的附件上限，写入上限留 5%、至少 1 MB 给文件尾。码率按「上限装得下 180 秒」计算，在 1 到 4 Mbps 之间，所以非直连的 50 MB 上限也能录满。
- 音频编码由 CameraX 按手机的媒体配置选，App 指定不了。多数真机是 AAC；模拟器配置只有 AMR，录出来浏览器可能放不出声音。
- `hasAudio` 为假表示录制中途麦克风被系统静音或抢走，画面仍保留。
- 退后台和锁屏由原生层按 Activity 的 `onStop` 停止，不依赖 JS 是否还在跑。权限弹窗不会触发它。

## 上游接线

| 文件                                                            | 改动                                         |
| --------------------------------------------------------------- | -------------------------------------------- |
| `apps/mobile/src/features/threads/ComposerAttachmentButton.tsx` | 拍照入口外包一层 `captureWithCamera`         |
| `apps/mobile/src/features/voice-input/VoiceInputProvider.tsx`   | 听写配置录音时占用麦克风，释放录音时一起放开 |
| `apps/mobile/src/i18n/translations-cn/*.json`                   | 相机、麦克风被占用的 4 条提示                |

同步上游时这两个文件冲突就取上游，再补回接线。

## 撤回

删 `apps/mobile/modules/t3-live-camera-cn/` 与 `apps/mobile/src/features/liveCamera/`，去掉上表两处接线，`browserHub.cn.ts` 的 `bytes`、`headers`、`query` 可留可删，再跑 `vp run i18n:check` 清掉 4 条文案。
