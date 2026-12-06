# 手机端语音助手

用户要的是「手机常驻语音助手，直接连在 T3 的一个对话里」，并且做进 T3 客户端，不另做 App。切片按「朗读 → 说话 → 关键词唤醒 → 续签与云端朗读」推进（S1–S4，背景与原独立 App 见总仓 `code/voice-assistant/README.md`）。本文只写 fork 安卓版里的现行结构。

## 现行形态（S1 朗读）

- **入口**：安卓会话页头部溢出菜单「朗读回复」，开关按会话记住；开启后这一会话新到的 Agent 回复按句用系统 TTS（`zh-CN`）读出，首句写完就开读，不等整条回复结束。朗读中头部工具栏多一个「停止朗读」按钮（`stop.fill`），点下立即打断。
- **只读新回复**：开启那一刻（或回到这个会话、App 回到前台时）屏上已有的回复不读；正在流式输出的那条从它未写完的那一句读起。之后上滑加载的更早历史不读：新回复必须排在此前见过的所有行之后。投影的 `position` 是列表下标（`client-runtime` `orchestrationV2Projection.ts` 会重排），历史从上方插入会整体平移，所以只看先后顺序，不比 `position`。断线重连一次补回多条已完成回复时只读最新一条。
- **不重读**：回复文本是整段替换下发的，按每条回复记「已读到的偏移」只读新增句子；回复被改写变短时不回头重读，回复完成后再变的文字也不读。
- **不读的内容**：围栏代码块整块（流式时未闭合的代码块也不读）、链接网址（链接文字照读）、裸网址、图片、HTML 标签、表格分隔行与 Markdown 记号。ASCII 的 `.` `?` `!` `;` 后面跟空白才算断句，网址和文件名里的不切；全角 `。！？；` 与换行直接断句。
- **停止**：停下的那条回复后续句子不再读，等它结束；下一条回复照常读。关掉开关、离开会话、App 进后台都会停下。
- **单一发声**：安卓会同时挂着多个会话页，只有当前聚焦且开着朗读的会话占用发声，后占用的会话让先前的停下。同一会话可能同时挂着两个头部，占用按会话计数，最后一个放手才停；占用者离开时交给仍在屏上、开着朗读的会话。
- **数据来源**：用会话页已有的订阅状态 `environmentThreadDetails.visibleTurnItemsAtom`（`useAtomSubscribe`，不触发重渲染），只取 `visibility: "local"` 的 `assistant_message`（排除 fork 来源继承的与分叉标记），不另起连接。Codex 的过程说明（`phase: "commentary"`）也会读。
- **出错提示**：系统 TTS 启动失败、没有中文语音、单句播报失败时弹窗说明。
- **平台**：只做安卓。iOS 与未带新原生模块的旧包里 `requireOptionalNativeModule` 返回 null，入口不出现。

## 文件

fork 自有：

- `apps/mobile/src/features/voiceAssistant/`：`replySpeech.cn.ts`（切句、Markdown 剥离、读位跟踪，纯函数）、`voiceReplySession.cn.ts`（单一发声、开关存取、投影转回复列表）、`speaker.cn.ts`（`Speaker` 接口与原生实现）、`useVoiceReplyActions.cn.ts`（头部按钮与跟读接线），及三份 `.cn.test.ts`。
- `apps/mobile/modules/t3-voice-assistant-cn/`：仅安卓的 Expo 本地模块 `T3VoiceAssistantCn`。`AndroidTtsSpeaker.kt` 移植自独立 App，改为回调通知、只在排队时记 id（迟到的 `onStart` 不会把状态卡在「朗读中」），补 `onStop`。按会话开关存在 `SharedPreferences`（`expo.modules.t3voiceassistantcn.SETTINGS`）。清单声明 `<queries>` `android.intent.action.TTS_SERVICE`：目标 SDK ≥ 30 时不声明会绑不上系统 TTS 引擎。

## 上游接线

| 文件                                                | 改动                                                                                |
| --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `apps/mobile/src/features/threads/ThreadHeader.tsx` | 引入 `useVoiceReplyActions`，并把它返回的按钮追加进 `actions`；+2                   |
| `apps/mobile/src/i18n/translations/*.json`（11 个） | 文件末尾追加 7 条文案，`zh.json` 为中文，其余为英文种子；每个 +8/-1（原末行补逗号） |

原生侧 0 处上游改动（新模块靠 Expo 本地模块自动链接）。

## S2 接口预留

- `Speaker`（`speak` / `stop` / `isSpeaking` / `subscribe`）是会话跟读与发声之间的唯一接口。S2 的前台常驻服务（麦克风类型）换一个 `Speaker` 实现即可：例如由服务持有 `AndroidTtsSpeaker`，模块方法转发到服务。
- 开关存在原生 `SharedPreferences`，S2 的常驻服务在原生侧可直接读到哪些会话开着朗读，不必等 JS 起来。
- 跟读逻辑不依赖 React：`createVoiceReplySession` 的 `claim` / `release` / `update` / `stop` 可由后台订阅调用。
- 说话（S2）复用上游已有的听写 `src/features/voice-input/` 与 `/api/voice/transcribe`。

## 与上游 PR #35910 的关系

上游开放中的 `pingdotgg/t3code#35910`（feat(read-aloud)，12-06 未合并）做的是「点某条已完成回复旁的 Read aloud 才读」，手机端系统语音用 `expo-speech`，还带服务端合成与逐词高亮；它没有「自动读新回复」。本实现为此只用自有命名（`voiceAssistant`、`T3VoiceAssistantCn`，不用 `read-aloud` / `ReadAloud*`），避免合入时撞名。

**#35910 合入上游后**：改为在上游实现上只补「自动读新回复」这一层（沿用本文的读位跟踪与停止、单一发声规则，发声改走上游播放），并删掉自有 TTS 模块 `modules/t3-voice-assistant-cn/` 与 `speaker.cn.ts`。按会话开关届时迁到上游的偏好存储。

## 局限

- 只在 App 前台、会话页聚焦时读；锁屏、后台、录音说话、关键词唤醒分属 S2、S3。
- 真机未验证：TTS 引擎绑定、小米 HyperOS 中文语音、首句延迟、停止手感都待用户装包实点。
- 断句看标点与换行，很长且无标点的段落要等换行或回复结束才读；超过 3000 字的一句会被硬切。
- 行内代码的内容照读（文件名、命令会被念出来）；Codex 的过程说明也会读。
- 读的是当前会话自己的回复；子 Agent 会话、fork 来源继承的回复不读。
- 只接了 `apps/mobile` 安卓；iOS、`apps/mobile-nitro`、网页与桌面端不做。

## 撤回

- **整笔撤回**：`git revert $(git log --format=%H --grep "语音助手 S1 朗读" -1)`。
- **手工**：删 `apps/mobile/src/features/voiceAssistant/` 与 `apps/mobile/modules/t3-voice-assistant-cn/`，`ThreadHeader.tsx` 去掉那 2 行，各翻译文件删掉末尾 7 条（`vp run i18n:check` 会指出残留）。用户手机上残留的 `SharedPreferences` 无害。

## 同步上游时

- `ThreadHeader.tsx` 冲突时取上游，再把 import 与 `actions.push(...useVoiceReplyActions(...))` 两行补回 `menus` 之前。
- 翻译文件冲突时取上游，再在末尾补回 7 条。
- 上游若合入 #35910，按上文「与上游 PR #35910 的关系」改造。
