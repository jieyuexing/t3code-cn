# 手机端语音助手

用户要的是「手机常驻语音助手，直接连在 T3 的一个对话里」，并且做进 T3 客户端，不另做 App。用户装过 S1 朗读版后说「朗读不对，我想要的是对话」，所以现行形态是语音对话：说话、自动发出、读出回复、读完再听。后续切片（关键词唤醒、后台与锁屏）背景见独立语音助手的仓库 README，仓库与最终提交列在[总仓归档表](../../../../code/archive/README.md)。本文只写 fork 安卓版里的现行结构。

## 现行形态（S2 语音对话）

- **入口**：安卓会话页头部「语音对话」按钮（耳机图标）。点一下开始，对话中按钮高亮；正在读回复时点它，会打断朗读并马上开始听；其他时候点它就结束对话。输入框上方的状态条显示当前阶段，右侧 × 也能结束。
- **循环**：听 → 说完停顿 2 秒自动收尾 → 转写进草稿 → 用输入框自己的发送路径发到当前会话 → 等这一轮跑完 → 读出这一轮的最终回复 → 读完 0.6 秒后再听。Agent 还是会话原来的 Agent，发出的就是普通用户消息。
- **静音收尾**：每 100 ms 读一次录音电平（上游听写的 `audioLevels`，0–1）。≥ 0.12（约 −36 dBFS）算有声。说过话后安静 2 秒就停下送去转写；8 秒都没听到声音就丢掉这段，不送转写，因为有的模型会把静音转成字。连续两次没听到就结束对话。
- **转写**：沿用上游听写的通道（「设置 → 语音」选的手机本机、电脑或云端），不另选、不回退。本机不能转写时弹窗说明去「设置 → 语音」选电脑或云端；选了的通道没准备好时也弹窗，然后结束对话。
- **朗读**：走上游 read-aloud（`readAloudController.start`），用「设置 → 语音 → 朗读」里选的声音、语速与「跳过代码块」。朗读 id 与回复旁朗读按钮相同（`环境:会话:消息`），所以上游的播放条、逐词高亮、跟随滚动、暂停与停止都照常可用。朗读默认关闭；关闭时点「语音对话」会弹窗说明去选一种声音（如系统语音），不会自动替你打开。
- **读哪条**：本轮最后一条用户消息之后、本会话自己的最后一条完成的回复。不读 Codex 的过程说明（`phase: "commentary"`），也不读 fork 来源继承的回复。会话从忙变闲后等 3 秒；还没有可读的回复，就直接回到听。
- **读完的判定**（`readingOutcome`，单测覆盖）：上游控制器开始朗读时会先发一次 idle 再发 loading，点段落跳读、拖动、改语速也会原地重启，所以光看到 idle 不算读完。判定规则：本次 `start()` 返回之后，这条回复不再处于朗读中，才算读完；这条回复报错就算失败，弹窗说明后结束对话。用户在播放条上点停止，或改点别的回复来读，都算读完，接着开始听。
- **只做前台**：离开会话、切到别的标签、App 进后台都会结束对话。结束时停掉本会话的朗读（上游朗读默认允许后台播放，对话不沿用）和进行中的听写。对话期间屏幕常亮。开始听之前会先停掉任何正在进行的朗读，免得麦克风录进回复的声音。
- **兜底超时**：麦克风 20 秒没起来、发出后 30 秒都没开始这一轮，或者发送后草稿没清空（被拒、离线），都会结束对话。
- **平台**：只做安卓（`Platform.OS === "android"`），iOS 用官方 App。

## 文件

fork 自有，都在 `apps/mobile/src/features/voiceAssistant/`：

- `voiceConversation.cn.ts`：纯逻辑。状态机 `conversationStep`（listening → transcribing → sending → waiting → speaking，按阶段入场的 `step` 去重迟到事件），静音收尾 `hearLevel`，取最终回复 `finalReplyOf`，读完判定 `readingOutcome`。配 `voiceConversation.cn.test.ts`。
- `VoiceConversationBar.cn.tsx`：驱动与状态条，把各阶段接到上游听写、输入框发送和上游 read-aloud。
- `useVoiceConversationAction.cn.ts`：头部按钮；朗读关闭时只弹窗、不开始。

## 上游接线

| 文件                                                   | 改动                                                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `apps/mobile/src/features/threads/ThreadHeader.tsx`    | 引入 `useVoiceConversationAction`，把它返回的按钮追加进 `actions`；+4/-0（相对上游）                              |
| `apps/mobile/src/features/threads/ThreadComposer.tsx`  | 引入 `VoiceConversationBar`，挂在 `ComposerChoicesBar` 之后、`ComposerSurface` 之前，传入听写与 `handleSend`；+10 |
| `apps/mobile/src/i18n/translations-cn/*.json`（11 个） | fork 自有文件，含 11 条文案，`zh.json` 为中文，其余为英文种子；上游 `translations/` 不改                          |

原生侧 0 处改动，也不新增依赖：朗读用上游已带的 `expo-speech`（它自己的清单声明了 `TTS_SERVICE` 查询）与服务端合成，录音与转写用上游听写。

## 与上游的关系（12-12 核对）

- **#35910（read-aloud）已于 12-06 合入**：手动点按朗读、播放条、逐词高亮。本 fork 原有的 S1 自有朗读（`modules/t3-voice-assistant-cn/` 原生 TTS、按会话「朗读回复」开关、边写边按句读新回复）已删，对话里的朗读全部改走上游。
- **上游 main（12-11）没有免按键对话，也没有自动朗读回复**：#41012（非 Codex 的语音对话，提出的就是「转写 → Agent → 朗读」）与 #52587（只在发消息的设备上自动播放回复）都按「功能请求转 Discussions」关闭。#52587 把「按设备开关、自动播放回复的 voice mode」写成现有功能，但在上游 main 里查不到；推断它指的是下一条未合并的 #29394。
- **#29394（Codex 专用实时语音对话，跨仓 PR，head 12-09）仍开着**：走 WebRTC 实时通话（新增 `react-native-webrtc` 原生依赖），在 `apps/mobile/src/features/voice-mode/` 新增 `ComposerVoiceMode`，也改 `ThreadComposer.tsx`、`useVoiceInputController.ts`、`lib/audioSession.ts`。本实现不用 `voice-mode` / `VoiceMode*` 这类命名，也不改它碰的那几个听写文件。它合入后 `ThreadComposer.tsx` 可能冲突，按下文「同步上游时」补回。
- **上游 main 12-11 已合入听写改版（#52979、#53176），fork main 尚未同步**：#52979 加了「听写完一键发送」（`VoiceInputSession.queueSend`，`useVoiceInputController` 返回 `queueSend` / `sendPending`），并把听写控件改成麦克风与发送合一；`no-speech` / `unavailable` 等错误码不变。下次同步上游后：自动发送改用 `voiceInput.queueSend(...)`（删掉 `sendDraft` 与「草稿清空才算发出」的判断）；`ThreadComposer.tsx` 本段接线按新结构补回。服务端流式识别带 Silero VAD，但「说完了」的信号没有暴露给客户端，电平阈值收尾仍要保留。

## 局限

- 半双工：读回复时不听，说话打断只能点按钮，不能靠插话打断（没有回声消除时，插话检测会把扬声器的声音当成人声）。
- 收尾阈值（0.12、2 秒、8 秒）凭经验定，还没在真机上校准；环境吵时可能收不了尾，停顿长时可能提前发出。手机本机通道的电平是峰值 dBFS（`LivePcmCapture.kt`），电脑与云端通道用 `expo-audio` 的电平，两者刻度不同。
- 只读每轮最终回复；本轮没有最终回复（只有工具调用或报错）就直接回到听。回合中途等审批时一直停在「等待回复」，屏幕保持常亮。
- 开始对话时草稿里已有的文字会和转写一起发出。朗读语言随朗读设置（默认 `auto`），不再像 S1 那样固定 `zh-CN`。
- 只在前台、会话页聚焦时工作；锁屏、后台、关键词唤醒都没做。
- 真机未验证：录音与朗读切换音频会话的时序、系统语音的中文声音、电平阈值、打断手感都等装包实测。
- 只接了 `apps/mobile` 安卓；iOS、`apps/mobile-nitro`、网页与桌面端不做。

## 撤回

- **整笔撤回**：`git revert --no-commit $(git log --format=%H -E --grep "语音对话 S2 改建在上游|语音对话补|voice-assistant (记下上游 main|补上游复查)")` 后提交（实现、补测各一笔加两笔文档，`git log` 新的在前，顺序正好）。这会连带恢复 S1 自有朗读模块；只想去掉对话、不恢复 S1 的话，按下面手工删。
- **手工**：删 `apps/mobile/src/features/voiceAssistant/`，`ThreadHeader.tsx` 去掉 import 与 `actions.push(...useVoiceConversationAction(...))`，`ThreadComposer.tsx` 去掉 import 与 `<VoiceConversationBar …/>`，各翻译文件删掉末尾 11 条（`vp run i18n:check` 会指出残留）。用户手机上 S1 残留的 `SharedPreferences`（`expo.modules.t3voiceassistantcn.SETTINGS`）无害。

## 同步上游时

- `ThreadHeader.tsx` 冲突时取上游，再把 import 与 `actions.push(...useVoiceConversationAction(...))` 补回 `menus` 之前。
- `ThreadComposer.tsx` 冲突时取上游，再把 import 与 `<VoiceConversationBar …/>` 补回输入框 `ComposerSurface` 之前；如果 `voiceInput` 或 `handleSend` 改了名，跟着改传参。
- 翻译文件冲突时取上游，再在末尾补回 11 条。
- 同步到含 #52979 的上游，或上游合入 #29394 后，按上文「与上游的关系」改造。
