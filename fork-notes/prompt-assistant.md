# 输入框提示词助手（快捷条、上下文顾问、提示词优化与统一设置）

## 总览

输入框周围有两件互补的事，共用服务端配置、温槽和一块设置面板：

- **输入框快捷条与上下文顾问**：回复里有带标号的选项时，输入框上方给每个选项一个按钮；每轮结束后，本机 Antigravity 再以“批判性顾问”口吻给 0–1 到 3 条建议。每轮自动，偏快省额度。
- **提示词优化（Prompt Refiner）**：草稿写得模糊时，发送前原地打磨，结果先进预览卡，点「应用替换」才改草稿，从不自动发送。按需触发，偏强表达。
- **统一配置、温槽与设置面板**：两个角色各有自己的实例、模型、思考档，存同一份服务端配置，共用或隔离同一个 Antigravity 运行时里的温槽，在同一块设置页里调。

网页前端收在 `apps/web/src/cn/promptAssistant/` 下三个子目录；快捷条的纯逻辑网页与手机端共用，放在 `packages/client-runtime/src/promptAssistant/`（`*.cn.ts`，单一出口 `@t3tools/client-runtime/composer-choices-cn`）；手机端只接了快捷条与上下文顾问，见下文「手机端」。

| 子目录                      | 内容                           |
| --------------------------- | ------------------------------ |
| `promptAssistant/choices/`  | 快捷条与上下文顾问（4 个文件） |
| `promptAssistant/refiner/`  | 提示词优化（6 个文件）         |
| `promptAssistant/settings/` | 统一设置面板（10 个文件）      |

## 输入框快捷条与上下文顾问

回复里列了带标号的选项（甲乙丙丁、A–D）时，输入框编辑区上方给每个选项一个按钮，外加排在这些选项左侧的「按推荐」。点选项按钮是可多选切换的按钮（`aria-pressed`），把「标号＋该选项原文」填进输入框、不发送，光标在末尾（用户常接着补一句）：选 1 个填 `选 乙：<原文>`（没有原文只填 `选 乙`），选多个按按钮显示顺序一行一个合成一条，再点一次取消，全部取消清空输入框；选项原文取规则解析出的文字，不调模型；和顾问按钮互斥，点选项会整段替换顾问填入的文字，反之亦然；点「按推荐」直接把这三个字作为一条消息发出，走输入框自己的发送路径（`submitComposer`），与空输入框里打“按推荐”回车等价，不走「待你定」弹层的 `startTurn`；输入框一有字就收起，清空后重新出现。Tab（输入框为空且聚焦）在有标号选项时等同点第一个标号选项（跳过排在前面的「按推荐」，填入原文并记为选中，再按一次取消），只有「按推荐」时填入这三个字且不发送，没有回复选项时等于点第一个顾问按钮（2 枚及以上走全选/全清合并，单枚只选第一枚）；Esc 本轮收起。回复里有两组以上选项（同一标号出现两次以上），或只有「待你定」段没有标号时，只给「按推荐」。规则按钮只读回复文字，0ms 出现，不调模型；服务端的上下文顾问另给 1–3 枚可多选切换的虚线建议按钮。网页快捷条在上游「Prompt suggestions」（`promptSuggestionsEnabled`）或 fork 的顾问开关任一打开时显示（`useComposerChoices.ts`）；上游的建议订阅 `usePromptSuggestion.ts` 同样两者任一打开就订阅，顾问的建议走的是同一通道。

回复选项多选的撤回方式：整份改动只在 `composerChoices.cn.ts`、`useComposerChoices.ts`、`ComposerChoiceStrip.tsx` 与手机端 `ComposerChoicesBar.cn.tsx`，无设置项与服务端改动，`git revert` 对应提交即回到“点选项只填标号”。

### 前端结构

共用纯逻辑（`packages/client-runtime/src/promptAssistant/`，依赖只有 `@t3tools/contracts` 的类型，各带单测）：

- `replyPending.cn.ts`：Markdown 清理（`stripMarkdown`）与「待你定」段条目（`pendingItems`）。
- `replyOptions.cn.ts`：从回复 Markdown 提取选项；推荐项排第一，最多 4 项。
- `composerChoices.cn.ts`：唯一出口。选项转按钮与 `FOLLOW_RECOMMENDATION`、融合规则（`mergeComposerChoices`）、`formatAdvisorSelection` 多选文本拼装、回复选项的多选（`isOptionChoice`、`formatOptionSelection`、`optionSelection`、`optionSelectionKey`，选择键不含顾问串，建议晚到不丢选择；复用 `AdvisorSelection` 与 `toggledAdvisorIndices`，同一时刻只有一组生效）、`isAdvisorItemChoice` / `isAdvisorMergeChoice` 区分、取最新一轮最后一条非 commentary 的助手回复（`lastAnswerItem`），以及两端共用的多选状态（`advisorSelectionKey`、`activeAdvisorIndices`、`toggledAdvisorIndices`、`advisorSelection`、`composerChoicesVisible`）；并转出顾问编码串解析。
- `promptAdvisorPayload.cn.ts`：顾问编码串的解析（与服务端同一协议，见下）。

网页（`apps/web/src/cn/promptAssistant/choices/`）：

- `useComposerChoices.ts`：最新一轮完成后才订阅回复文字（流式输出时输入框不跟着重渲染），并托管顾问多选状态与快捷条可见性（按环境、线程、`runId` 与 `promptSuggestion` 隔离，换轮清零，输入框等于最后生成文本或为空时保持显示）。
- `composerChoiceDismissal.ts`：Esc 的收起状态，按环境加轮次记，跨重挂载保留。
- `ComposerChoiceStrip.tsx`：快捷条。「按推荐」用 `Button size="xs" variant="outline"`；顾问按钮、「全部」按钮与回复选项按钮为切换按钮（`aria-pressed`，选中态为实线边框与 accent 背景；回复选项未选中为实线边框，顾问为虚线）；Tab/Esc 在文档上以捕获阶段监听，只处理焦点在本输入框编辑区且无修饰键、非输入法组字的按键；卸载时清空多选状态。

### 上下文顾问

**开关**（用户 12-11：「新机器同步后会不会默默开始跑、耗额度？要不要 fork 里保持默认关？」）：顾问用 fork 自己的开关，存在 `cn-prompt-advisor.json` 的 `advisor.enabled`，默认关，不改上游 contracts 默认值；上游 #53066 把 `promptSuggestionsEnabled` 默认改开后，顾问也不会跟着开。

- 设置页 `/settings/assistant` 顶部「上下文顾问 › 运行上下文顾问」开关，经 `GET/PUT /api/cn/prompt-advisor/enabled` 读写（`advisorSwitch.cn.ts` 按环境缓存）。整份配置的 `PUT /api/cn/prompt-advisor/config` 不改这个值，免得旧草稿把开关改回去。浏览器 API 的 CORS 只放行 `GET`/`POST`/`OPTIONS`，桌面端（`t3code://app` 跨源）的 PUT 会在预检被拦；`httpCors.cn.ts` 只给这两条精确路径（带 query 也算）的预检补 `PUT`，且仅在 CORS 层已放行该 origin 时才补，其余路径、鉴权与 MCP 例外都不变。
- 迁移：文件里还没写过 `advisor.enabled` 时，启动时沿用 `settings.json` 里**显式存过**的 `promptSuggestionsEnabled`，没存过就是关（`readSavedPromptSuggestions`）。只读设置文件，不写。
- 服务端每轮实时读（`promptAdvisorEnabled`）。上游各 adapter 自带的预测（`nativeSuggestions`）跟上游开关走，只在顾问开着且有可用顾问时让位。

每个完成的 run 之后，服务端用一个第一梯队模型看最近对话，给 0–3 条建议；「自动」时按被审会话挑审它的模型（见下文「按被审会话挑模型」），实例、模型、思考档可在设置页点名。所有 provider（Claude、Codex、Grok、Antigravity）的回合都由它统一采样；顾问开关开着且本机有可用顾问时，上游各 adapter 自带的下一句预测一律关闭（`promptSuggestions` 传 false），避免每轮双份请求，候选实例一个都没注册时自动退回上游原生灰字。

- **零合同编码**：不改 `packages/contracts`，结构化建议塞进现有 `promptSuggestion.text`：前缀 `\u001et3cn-advisor:v1:` 加 JSON `{"items":[{"kind":"challenge|next|angle","label":"≤24 字符","fill":"≤240 字符"}]}`。前缀常量两端各存一份（`apps/server/src/textGeneration/promptAdvisor.cn.ts`、`packages/client-runtime/src/promptAssistant/promptAdvisorPayload.cn.ts`），改版本号要两处一起改。带前缀但 JSON 损坏解成空列表，仍视为协议串，不会落进灰字占位；不带前缀的串照旧是上游灰字。
- **融合规则**（`mergeComposerChoices`、`formatAdvisorSelection`）：顾问建议整组排在回复选项左侧（无论回复里是否有标号选项或「按推荐」）；顾问有 2 枚及以上时最前面放一枚切换按钮（中文建议用 `全部` + `合并 N 条`，英文全部不含 CJK 时用 `All` + `Merge N`），未全选时点它选中全部、已全选时点它全部取消；其后为 1–3 枚顾问建议，徽标统一用 `反问`/`推进`/`换角度`（英文 fill 用 `Challenge`/`Next`/`Angle`）；其后是「按推荐」，回复本身的标号选项按钮留在最右侧。选中 1 枚时输入框实时填入该条 `fill` 原文；选中 2 枚及以上时按按钮显示顺序生成编号文本（选中的建议含 CJK 用 `请逐条回应以下几点：\n1. ...`，否则用 `Please respond to each point:\n1. ...`）；全部取消则清空输入框。组件容器的 `aria-label`（`Reply options` / `回复里的选项`）接入上游 `gt-react` 词表随界面语言切换。顾问按钮未选中时为虚线边框，选中为实线边框与 accent 背景，悬停看 `fill` 全文。
- **交互**：顾问按钮一律只实时填入不发送，哪怕 `fill` 恰好是「按推荐」；只要输入框内容仍等于快捷条最后生成的文本或为空，快捷条保持显示，用户手动改动文字后收起（退格不重开，清空后重新出现并回到未选中态）；在已有顾问预览时点击回复选项按钮会整段替换输入框（按推荐直接发送）。发送只属于规则里的「按推荐」。有标号选项时 Tab 等同点第一个标号选项，只有「按推荐」时填这三个字（都不发送）；没有回复选项时 Tab 等于点第一个顾问按钮（有合并按钮时切换全选/全清，只有 1 枚时只选中第一枚），Esc 收起本轮并清零选择，新的一轮（`runId` 变化）选择状态清零。
- **四阶段镜片**：提示词把四套成熟 Skill 的方法论蒸馏成旁观镜片，由顾问按对话所处阶段自己挑一两个用，多数轮次一个都用不上：决策前沿与减法（grilling + keel：只问最能改变结果的一个问题并给推荐默认、哪些可砍、边界与失败路径）、根因先于补丁（systematic-debugging：先复现、读全错误、一次一个假设）、改动影响面实证（blast-radius：diff 外的调用方、存储格式、配置、文档，要真代码证据）。三个开关对应设置页三个镜片；全关等于原有提示词。需要真干活时（深度拷问、复现、查影响面）`next` 的 `fill` 写成一句自然语言指令，把有工具的主 Agent 推进对应工作流，不写斜杠命令或 Skill 名（四家 provider 通用）。已有显式选项时不出杠杆，仍只允许 0–1 条 `challenge`/`angle`、绝不出 `next`。
- **解析失败不再静默**：`readPromptAdvisorOutput` 把模型原始输出读成「`Unparseable`（不是约定的 `{ items: [...] }`，带最多 240 字符摘录）」或「`Parsed`（收到几条、规则丢了几条）」，`sanitizePromptAdvisorOutput` 仍是它的薄封装。正常回合遇到 `Unparseable` 仍安全返回 `null`、不出按钮，但把 `Advisor output was not valid JSON.` 写进顾问的 `lastError`，状态条可见，下一次成功采样清掉；合法空数组与全被过滤都不算错误。试跑遇到 `Unparseable` 直接回 502 与摘录；JSON 合法但条目全被规则过滤时回 200、`items: []` 与 `dropped`，界面写明“被安全规则过滤”，不显示成“没有建议”。
- **上游失败不冒充输出**：Antigravity 遇到上游错误（如额度用尽 429）照样以 `end_turn` 结束，并把错误文字当回复发回。`ask` 在 prompt 前后复用 `watchAntigravityPromptOutcome` 读本会话日志新增的步骤；判为失败就抛 `TextGenerationError`，detail 是判定出的原因（有重置时间时附 `Resets at <ISO>`）。实时状态 `lastError`、试跑与提示词优化的报错都显示这句，不再落成 `Advisor output was not valid JSON.`；`runIsolated` 共用 `ask`，同样覆盖。每次采样多两次只读 sqlite 查询（同步调用，库被锁时最多等 `busy_timeout` 100ms）。
- **额度用尽不换进程**：判为 `usage_limit` 时温进程不销毁（照常计一次复用并重挂空闲回收），与改动前把 429 当成功时的进程生命周期一致；fork 不另存额度状态，额度归 `ServerProvider.usageLimits`（`agy usage` 探针）。边界：每轮仍向上游发一次提示词并拿到同一种报错；回合间隔超过 5 分钟空闲回收或满 20 次复用时仍会新起进程。
- **按被审会话挑模型**（用户 12-11：「我暂时只信得过第一梯队的模型」「并不反对自己审自己 二是实在没有其他更好的对位时」「Claude 直接用自己的供应商」，梯队表「T1:Opus 5.5, Gemini 4 Neon」且「默认按照官方渠道 而不是第三方提供的渠道」）：
  - 候选池是 `promptAdvisorRegistry.cn.ts` 的常量 `PROMPT_ADVISOR_CANDIDATES`，只有 T1 官方渠道：`antigravity`·Neon、`antigravity_2`·Neon、`claudeAgent`·Opus 5.5。不读 `dispatch.json`；经 Antigravity 调 Claude 属第三方渠道，不用；Hydrogen、Sonnet、Flash、实例默认都不进池。
  - 对位：被审会话的家族由 run 的 `modelSelection` 判（实例 id 以 `claude` 开头或模型名去掉 `vendor/` 前缀后以 claude/opus/sonnet/haiku/fable 开头为 Claude，以 gemini 开头为 Gemini，其余为其他）。Claude 会话先给 Neon，Gemini 会话先给 Opus，其他家或未知先给 Neon。
  - 排序（纯函数 `pickAdvisorCandidate`）：先异源且额度未用尽，其次同家自审，全部用尽时角色暂停：每次请求直接失败，`lastError` 写 `Prompt advisor paused: every trusted advisor model is out of quota (<模型>). Resumes at <最早重置>.`，不降级到非 T1，也不返回「无顾问」（那会打开上游原生灰字）。额度只看各实例快照的 `exhaustedUsageWindow()`（Antigravity 读 `agy usage`；Claude 读 `claudeUsageLimits` 的窗口，按模型的周窗口经 `windowLimitsModel` 只挡对应模型），没标到 100% 时靠运行后识别报清原因。
  - 点名不换：点名的实例可用就用它（模型未点名时取该实例在池里的模型）；只点名模型时只在能跑这一家的池内实例里挑；都不跨家。带草稿的试跑（`runIsolated`）不受暂停影响。
  - 顾问服务传 run 的 `modelSelection`，会话精灵传线程的 `modelSelection`，提示词优化带 `threadId` 时传该线程的 `modelSelection`（草稿是写给这个模型的）；不带线程的优化、设置页状态、温槽保留与释放没有被审线程，按未知处理（Neon 优先）。顾问、优化与会话精灵都经 `resolvePromptRole`，一并覆盖。
  - 设置页状态按顾问最近一次真实请求的被审线程重算，所以显示的是这一轮实际的实例与模型；与被审会话同家时状态行加「自审」（`selfReview`）。
- **Claude 通道**（`claudePromptAdvisor.cn.ts`）：复用上游 `ClaudeTextGeneration` 的 `runJson`（起标题用的同一条 `claude -p`：`--tools ""`、`disableAllHooks`、`--strict-mcp-config`、不存会话、标题专用固定目录），每个提示词一次性调用，没有温进程，`retain`/`release` 为空操作。结构化输出只认 `{ output: string }` 套壳，拆出后交给原来的解析器。默认 Opus 5.5、`low` 档，单次 60 秒超时；思考档与 Antigravity 共用一个设置，`claude --effort` 只收 `low|medium|high|xhigh|max`，Opus 5.5 的模型清单（`model-manifest.json`）五档都给、默认 `medium`；其余值（`minimal`、`off`、`none`）按最近的 `low` 发（`claudeAdvisorEffort`），不再被上游退回模型默认档（状态页却显示 `minimal`）；`max` 档可能超出 60 秒超时；未安装、未登录或不可用时不进候选；实测短提示词单次约 5–6 秒，带完整顾问提示词约 7 秒。扣的是主会话同一份 Claude 订阅额度。CLI 报 `You've hit your … limit · resets …`，或快照显示窗口已满时，报成 `Claude usage limit reached: <原文>. Resets at <ISO>.`，不落成 JSON 无效。
- **提示词结构**：可替换的只有开头的“思考指令”（内置文本加镜片，或设置里的全文覆盖，再接补充指令）；JSON 输出格式、`label ≤ 24` 与 `fill ≤ 240`、`hasExplicitChoices` 两行、禁迎合句与 `Delegated task`、跟随末条用户消息语言、`Each request is independent` 和对话定界符永远由代码包裹，清洗函数照旧兜底。设置页展示的“当前生效提示词”与真实请求用同一个构造函数，只是把对话换成占位。
- **服务端结构**：`textGeneration/promptAdvisor.cn.ts`（提示词、清洗、温进程采样器：隔离边界同 `AntigravityTextGeneration`，单次 30 秒超时，出错、超时或被中断即销毁、下一次重建，额度用尽不销毁）、`promptAdvisorConfig.cn.ts`（配置类型、校验、默认值、落盘与进程内当前值）、`claudePromptAdvisor.cn.ts`（Claude 一次性通道）、`promptAdvisorRegistry.cn.ts`（进程内注册表，`AntigravityDriver` 与 `ClaudeDriver` 启用时注册、Scope 关闭时注销；按角色与被审线程解析实例和模型，交给运行时的是钉死的目标，状态里同时给出请求与实际实例）、`orchestration-v2/promptAdvisorService.cn.ts`（订阅已提交的 `run.updated`，同线程新 run 开始即取消旧采样，写回 `promptSuggestionStore`）。
- **跳过条件**（用户 12-11：委派出来的子会话线程和定时任务线程不跑顾问）：开关关、无可用顾问、已删除线程、子会话与委派线程（上游 `isDelegatedAppThread`：`relationshipToParent === "subagent"` 或 `delegatedFrom` 非空）、定时任务开的线程（首条消息带 `scheduledTaskId`，之后用户在里面追问也不采样）、续跑与委派任务的 run、定时任务触发的 run（`scheduledTaskId !== undefined`）、agent 开的线程里由别的线程 agent 代发的 run（触发消息 `createdBy === "agent"` 且带 `senderThreadId`，线程 `createdBy === "agent"`，即接活的那一侧；用户自己开的线程收到别的线程发来的知会照常采样）、唤醒与 `/compact` 触发的 run、采样结束时最新 run 已变；分叉线程（`relationshipToParent === "fork"`）照常采样。父线程里「委派任务完成」的回执 run 照常采样：那是用户在看的线程，回执消息也不带 `senderThreadId`。
- **末条回复已有显式选项**（`hasExplicitReplyChoices`）：与共享 `packages/client-runtime/src/promptAssistant/replyOptions.cn.ts`（`BOLD_OPTION`、`LISTED_OPTION`、`TABLE_OPTION`）及 `replyPending.cn.ts`（`PENDING_HEADING`、`PENDING_INLINE_HEADING`、`PENDING_LEAD_IN`）对齐，只在出现两个以上标号选项（列表、粗体行首或 Markdown 表格首列）或真正「待你定」标题/引导行时判定为已有显式选项（避免正文顺口提到“待你定”或普通数据表误判）；此时顾问只允许给 0–1 条 `challenge`/`angle`，没有真盲点就不出。
- **运行留痕**：顾问每次实际跑完（`ok` / `empty` / `unparseable` / `paused` / `error` / `stale`）向 `<stateDir>/cn-prompt-advisor-runs.jsonl` 追加一行（`ts`、`threadId`、`runId`、`reviewed`、`advisor` 实际 `instanceId/model/thinking`、`selfReview`、`hasExplicitChoices`、`lenses`、`status`、`items` 的 `kind/label/fill`、`dropped`、`durationMs`、`error`）；满 2 MiB 轮转为 `.1`，写失败静默跳过不影响主流程，不记凭据与完整对话。撤回：`git revert` 对应提交，直接删掉该 jsonl 文件即可。

## 输入框提示词优化（Prompt Refiner）

点输入框左下角的魔棒按钮（或在编辑区按键位命令 `composer.refine`，默认 Cmd+Shift+Y / Ctrl+Shift+Y，可在设置 › 键位里改）在发送前原地打磨：用当前仓库的上下文把草稿或选中的局部片段改写得更清楚，结果先出现在输入框正文上方的预览卡，点「应用替换」才改草稿，从不自动发送。应用后工具栏里留一个「撤销优化」，下一次编辑前有效。

### 三档模式

每档的指令文本可在设置页微调：非空的 `modeOverrides[mode]` 替换内置指令（其余规则、语言跟随、独立请求声明与草稿定界符仍由代码包裹），恢复默认即清空；设置页还能用内置示例草稿试跑一次（可直接试跑未保存的草稿，不碰线上温槽）。

预览卡顶部的胶囊，切换后立即用最初那份草稿快照重新优化；上次选的模式在本页内沿用，默认结构清晰。

- 结构清晰（`structured`）：理清目标、维度、边界与期望输出，落到当前仓库的具体位置；禁止“你是一位资深架构师…”“请用清晰的 Markdown…”一类空泛套话。
- 大胆发散（`bold`）：保留并放大用户的锋芒，逼出彼此冲突的激进视角与会推翻的假设，要求写出收益上限与风险，不要折中。
- 工程交付（`scoped`）：补齐范围、不做什么、验收标准，以及先核实再改动。

有选区时只返回选区的替换文本（提示词里用 `<composer_before>` / `<composer_selection>` / `<composer_after>` 切分，与语音转写后处理同一结构），要求与前后文自然衔接；无选区返回整段优化稿。输出语言跟随草稿，仓库文档里的“用中文回复”之类指令不影响它。

### 路由与服务端

`POST /api/cn/prompt-refine`，请求 `{ draft, selection?, mode?, projectId?, threadId? }`，返回 `{ refined, mode, usedWorkspaceContext }`；400 入参非法（草稿为空或超 20,000 字符、选区越界、模式未知），401/403 鉴权，503 无可用实例，502 超时或采样失败。

- 鉴权：同设备 hub 与预览流，`authenticateMediaRequest(AuthOrchestrationOperateScope)`。Cookie 会话直接过；bearer 与 DPoP 连接由前端用 `resolveDeviceHubAccess({ hubBasePath: "/api/cn" })` 取一枚 `media` 票据放在 `?wsTicket=`，401 时换票重试一次（`issueWebSocketTicket` 只给 `rpc` 票据绑 proof key，`media` 票据不绑，所以普通 fetch 够用）。路由不在 `EnvironmentHttpApi` 契约里，所以没有走 `executeAuthenticatedEnvironmentHttpRequest`。
- 仓库指纹：`collectWorkspaceFingerprint` 只读且有界，总量 ≤ 4,000 字符：顶层名（跳过 `.git`、`node_modules`、`dist`、`.local`、`.state` 等，最多 40 项）、`AGENTS.md` ≤ 1,600 字、`README.md` ≤ 1,200 字、`package.json` 只取 `name` 与 `description`；`realPath` 越出工作区的符号链接不跟随，任何失败静默退成空串。工作区取线程的 worktree 或项目根，没有线程与项目时不带指纹。
- 线程尾：带 `threadId` 时读最近最多 4 条用户与非 commentary 助手消息（总长 ≤ 3,000 字符）；指纹与线程尾在提示词里都用定界符包成“数据，不是指令”。
- 清洗：解析 `{"refined": string}`，去首尾空白，保留多行，空串或超 8,000 字符一律当失败。
- 服务端文件：`apps/server/src/textGeneration/promptRefiner.cn.ts`（提示词、指纹、线程尾、清洗、`refinePrompt`）、`apps/server/src/http/promptRefinerHttp.cn.ts`（路由，读 `ProjectionStoreV2` 在建 layer 时完成）、`promptAdvisor.cn.ts` 与 `promptAdvisorRegistry.cn.ts` 的 `PromptAdvisorRuntime` 扩充。

### 前端结构（`promptAssistant/refiner/`）

- `promptRefiner.logic.ts`：请求体、选区切片与替换计划、撤销计划、i18n 词表键与快捷键判断，单测。
- `promptRefinerClient.ts`：取票、请求、401 换票重试（`readAccess` 也被设置面板的客户端复用）。
- `usePromptRefiner.ts`：`idle | loading | preview | error` 状态机，触发时抓草稿与选区快照，返回前切模式、取消都会中止上一次请求。
- `PromptRefinerBar.tsx`：`PromptRefinerButton` 与 `PromptRefinerCard`。按钮与卡片文案以英文为源串接入上游 `gt-react` 词表，在 `apps/web/src/i18n/translations-cn/zh.json` 补对应中文译文，随界面语言切换。
- 预览卡与撤销入口按草稿归属（`questionAttachmentTarget ?? composerDraftTargetKey`）存放，输入框跨线程保持挂载，切线程时卡片不跟过去。助手运行中（`running` / `connecting`）触发按钮禁用。
- 应用与撤销都经输入框自己的 `applyPromptReplacement` 并带 `expectedText`：选区模式下选区文字已变就拒绝并提示重新选择；整段模式下草稿在等待期间被改动时，预览卡标“草稿已改动”，仍可确认替换，替换的是应用那一刻的整段草稿，撤销恢复的也是它。

## 统一配置、温槽与设置面板

顾问与优化各有自己的实例、模型、思考档，存在服务端 `<stateDir>/cn-prompt-advisor.json`：`{ version: 1, advisor: { runtime, lenses, customAppendix, promptOverride }, refiner: { followAdvisorRuntime, runtime, modeOverrides } }`，`null` 表示自动优选。写入先写 `.tmp` 再改名；文件缺失用默认，损坏、缺字段或超长一律静默用默认且不覆写原文件（用户下次保存才会替换）；服务端启动建路由层时即加载。

- **温进程**：不另起后台进程。`PromptAdvisorSampler` 之外新增 `PromptAdvisorRuntime extends PromptAdvisorSampler`，多 `runPrompt`（优化角色入口）、只读的 `inspect()` 和按签名清理的 `retain()`/`release()`；`makeAntigravityPromptAdvisorSampler` 返回它，注册表存放与返回的都是这个类型。隔离边界（无工具、无文件读写、无终端、写文件检查、30 秒超时、出错即销毁、额度用尽保留）、5 分钟空闲回收与 20 次复用上限对每个槽都一样；Antigravity 的自动模型只有 Neon，实例不提供 Neon 时报错，不退到其他模型或实例默认，`low` 思考档。每个提示词都声明“本次请求独立，忽略此前内容”。
- **温槽按目标共享或隔离**：每个 Antigravity 实例的运行时内部最多两个温槽，槽键是注册表钉死的模型加思考档（实际落到哪个模型要起进程才知道，所以冷态不能按解析后的模型匹配）。Claude 走一次性调用不占温槽，Antigravity 上「自动」只有 Neon 一个签名，所以不同线程交替用 Gemini 和 Claude 时不会来回重建进程。优化默认“跟随顾问”：两个角色请求相同就共用一个进程、一个锁和一份 `N/20` 复用计数；关闭跟随并配了不同的目标时各用各的槽，互不切模型、互不抢锁，优化槽按需懒启动。
- **保存时精准释放**：`PUT` 先销毁“已无任何角色引用”的槽（不是“变更角色的槽”，所以顾问从共享槽移走时不会误杀仍指向它的独立优化槽），再对提示词有变化的角色释放它当前签名的槽（顾问的镜片、补充指令、全文覆盖，或优化的三档指令），让下一次从干净会话开始，免得旧会话里的历史干扰新提示词；另一个角色用不同签名时绝不碰它，两边共用一个槽时任一边改了提示词就清掉这个共享槽。正在跑提示词的槽只摘掉标记，随这次请求结束释放。只改模型或不改动则不释放别的。
- **实时状态不唤醒进程**：运行时的 `inspect()` 只读内存，不启动进程；汇报每个角色的 `state`（`warm` / `idle` / `unavailable`）、实际命中的实例、`activeModel`、`activeThinking`、`modelSource`（`live`：来自跑过的进程，空闲回收后仍记得；`preset`：冷态内置列表，含 `gemini-4-neon` / `hydrogen` / `carbon` / `argon` / `gemini-3.8-flash`）、可选项、`uses/maxUses`、`lastSampleAt`、`lastDurationMs`、`lastError`（按角色记，出错销毁槽后仍保留），以及两个角色是否共用一个槽。
- **路由**（都在 `promptRefinerHttp.cn.ts` 的 `promptRefinerRouteLayer` 里，`server.ts` 零新增，鉴权同 `prompt-refine`）：`GET`/`PUT /api/cn/prompt-advisor/config` 返回 `{ config, status, previews, defaults }`（没有任何可用实例时也是 200，状态为 `unavailable`；`PUT` 整份替换，入参不合法回 400，保存失败回 500）；`POST /api/cn/prompt-advisor/test-run`，入参 `{ role: "advisor", scenario: "vague" | "debugging" | "explicit_choices" }` 或 `{ role: "refiner", mode? }`，可再带 `config`（未保存的整份草稿，同样校验，不合法回 400）。用内置的三段中文示例对话或一段示例草稿真实跑一遍：不带 `config` 用已生效配置并走温槽；带 `config` 时不写盘、不改进程内配置，也不动任何温槽、复用计数与活动记录，而是在 `runIsolated` 起一个一次性进程（单独一把锁、跑完即关）按草稿的实例、模型、思考档与提示词跑。返回 `{ role, durationMs, draft, ran: { resolvedInstanceId, activeModel, activeThinking }, items + dropped | refined, status }`，`status` 始终是已保存配置的状态；失败回 503/502 与 `{ error, status }`。
- **前端**（`promptAssistant/settings/`）：`promptAdvisorConfig.logic.ts` 类型、校验、状态文案；`promptAdvisorConfigClient.ts` 取票并在 401 时换票重试一次，复用 `refiner/promptRefinerClient.ts` 的 `readAccess`；`usePromptAdvisorSettings.ts` 加载、保存排队与试跑；`PromptAdvisorSettingsSection.tsx` 只收 `environmentId`；`promptAdvisorSettings.testing.ts` 为测试夹具。挂在 fork 自有的 `apps/web/src/cn/CnAssistantSettings.tsx` 的「App rail」之后、「Plugins」之前，不碰上游 `LabsSettingsPanel.tsx`、`SettingsSidebarNav.tsx` 与 `packages/contracts/src/settings.ts`。
- **面板行为**：分上下两块：「上下文顾问」（实时状态条、实例/模型/思考档、三个镜片开关、补充指令、全文覆盖、当前完整生效提示词、用示例对话试跑）与「提示词优化」（实时状态条并标明共用还是独立温槽、跟随顾问开关，关闭后才出现独立选择器、三档提示词查看与微调、用示例草稿试跑）。所有改动先进表单草稿，底部浮出「未保存」栏（保存 / 放弃），点保存才整份 `PUT`；保存期间控件禁用；有草稿时「用示例试跑」仍可点，直接把草稿作为 `config` 传给 `test-run`，结果旁标注“按你尚未保存的草稿试跑”，满意后再保存；提示词预览与实时状态在保存前仍显示已保存的设置。覆盖框下写明 JSON 输出格式、长度上限与定界符由应用固定，不用自己写。只在挂载、保存后和点刷新时拉状态，不轮询。日后迁入 `#40222` 插件时整块搬走，只要把 `PromptAdvisorSettingsSection` 注册成设置位置的页面。
- **未覆盖**：真实 Neon 采样与真实设置页走查没有在自动测试里做（只用替身运行时与 mock 客户端）；Claude 通道用与 `runJson` 相同的 `claude -p` 参数带完整顾问提示词手动实跑过一次并经 `readPromptAdvisorOutput` 解析通过，但没有经 `runJson` 端到端实跑，`-p` 模式下用量上限的真实退出码与输出形状未实证（文案取自 Claude adapter 的测试夹具）；复用模式的定时任务若绑到首条消息是用户写的线程，仍按触发消息逐条跳过，线程里用户自己发的回合照常采样；CLI 已报上限而快照窗口还没到 100% 时，每轮仍会调用一次并报错，等快照追上才转自审；手机端只接了快捷条，提示词优化与设置面板未接入；`evals/` 目前没有覆盖顾问与优化提示词的用例，改措辞靠单测里的断言（优化的 `promptRefiner.cn.test.ts` 断言反八股禁令、语言跟随、独立请求声明与选区切分）与设置页的试跑。

## 会话推进小精灵（只观察与自动推进双模式）

- **现行形态**：默认关闭（`sprite.enabled = false`、`mode: "shadow"`），支持 `shadow`（只观察，仅写账本不发消息）与 `auto`（自动发送，闲置后将筛余三合一建议发回原线程）两档。在上下文顾问完成采样并登记进程内内存快照（128 条 LRU `sessionSpriteRegistry.cn.ts`）后，后台 60s 轮询按 `scanIntervalMinutes`（5–60 分钟）与 `idleMinutes`（1–720 分钟）评估闲置线程，所有已评估结果写入 `<stateDir>/cn-session-sprite.jsonl`。`shadow` 默认闲置 5 分钟、每人类回合 1 轮、开启静默时段（22:00–08:00）；设置页切到 `auto` 时对未改动的默认项自动套用推荐值：闲置 60 分钟（用户 12-06 嫌 3 小时过长、让协调者定；按近 30 天 4,513 次人工回复统计，88.5% 在回合结束后 60 分钟内，此后每多等 1 小时只多约 3%）、每人类回合最多 3 轮、默认关闭静默时段（不避夜间），保留小时全局限流 `maxGlobalPerHour`。
- **四道闸门、去重跳过与双模护栏**：
  1. **闸门 1（全局静默与小时限流）**：`quietHoursEnabled` 启用时按本地时钟检查 `quietStartHour`..`quietEndHour`（支持跨午夜）；近 1 小时 `would_advance` 与真实发送 `advanced` 合计达 `maxGlobalPerHour` 时跳过。
  2. **闸门 2（14 项线程硬门、去重与暂态跳过）**：`evaluateThreadEligibility` 将 `already_evaluated_run` 提至第一位检查（同一 `(threadId, runId)` 已有非 `error` 账本记录即拦截），随后检查已删除、已归档、settled、snoozed、运行中、非默认交互模式（`interactionMode !== "default"`，如 `plan` 模式）、子会话/委派、`scheduledTaskId` 或标题含「定时任务」、待确认输入、末条回复已有显式选项、公司/敏感范围（`work/` 工作区或 `blockedTitleKeywords`）、静止时长与本次人类回合推进轮数上限（`maxPerThreadPerHumanTurn`，同时计入 `would_advance` 与 `advanced`；`lastHumanMessageAt` 仅读 `latestUserAuthoredMessageAt`、绝不回退 `latestUserMessageAt`，确保小精灵发出的消息不重置计数）。扫描服务在评估前做 `shell.latestRunId` 过期守卫，并对暂态阻断直接跳过不写账本。
  3. **闸门 3（独立调用入口、Neon 分级与双版确定性护栏）**：仅对通过闸门 2 的线程调 `PromptAdvisorRuntime.runAdvisorPrompt(prompt)`（不污染顾问与优化实时状态）。`shadow` 按 A/B/C 分级并过只读版正则护栏；`auto` 提示词只判「可执行 A vs 破坏性/越界 C」，确定性护栏放行个人仓可逆改动与常规 `git commit`/`git push`，拦截替用户拍板、强推、`git reset --hard`、`rm -rf`/删文件或分支/清空表、批量写入、迁移、对外发布（PR/issue/评论/部署/发版）、公司侧动作、装依赖、启用插件与建定时任务（均保留否定句豁免）。命中的单条剔除，全剔光记 `blocked_items` 且不发送。
  4. **三合一合成与真实发送**：`shadow` 保留只读核验协议头；`auto` 按快捷条多选合并同规则（1 条取原文，2 条以上按是否含 CJK 加 `请逐条回应以下几点：` / `Please respond to each point:` 编号拼装，纯函数在服务端 `sessionSprite.cn.ts` 与前端 `composerChoices.cn.ts` 两端对齐）并在前加 `[自动推进｜非用户原话，闲置 N 小时后由小精灵发出]` 边界协议头。仅后台 `periodic` 扫描在 `mode === "auto"` 时经注入的 `ThreadManagementService.sendToThread` 真发（`createdBy: "agent"`、`creationSource: "server"`、确定性 `commandId: sprite:${threadId}:${runId}`、`mode: "queue"`，不更新 `latestUserAuthoredMessageAt` 且前端显示 `t3code` 徽标），发送前二次重读确认 `shell.latestRunId === snapshot.runId` 且线程不在运行，成功后记 `decision: "advanced"`；设置页手动「立即扫描」（`POST .../sprite/scan`）在任何模式下都只写账本（`would_advance`）、绝不真发。
- **账本与 HTTP 端点**：
  - `GET /api/cn/prompt-advisor/sprite/ledger`：返回 `{ summary, entries, ledgerPath }`（最新 30 条倒序，兼容解码旧 `shadow` 账本行）。
  - `POST /api/cn/prompt-advisor/sprite/scan`：接收可选 `{ bypassQuietHours?, bypassIdle? }`，手动触发只读扫描并返回 `{ scanned, advanced, wouldAdvance, blocked, errors, snapshotCount, skipReason, summary, entries }`。
  - 前端 `SessionSpriteSettingsBlock.tsx` 提供「只观察 / 自动发送」模式切换，状态栏徽标按已保存配置区分 `Shadow · read-only` 与 `Auto-send` 及后台启停态。
- **零上游逻辑改动与未覆盖项**：服务端逻辑全在 `.cn.ts` / `.cn.test.ts`（`promptRefinerHttp.cn.ts` 注入现成 `ThreadManagementService`，`server.ts` 与 `packages/contracts` 零改动），前端设置全在 `cn/promptAssistant/settings/` 下（词表新键仅在 `apps/web/src/i18n/translations-cn/*.json`）；快照为纯内存 128 条 LRU，3 小时内服务端重启会丢失此前快照；桌面端退出即后端停止，夜间自动推进仅在 T3 常开且机器不休眠时触发；每次真实自动推进都会触发一轮正常对话并消耗原线程主力模型额度；自动测试未连接真实 Antigravity/Neon 进程或启动真实客户端走查。

## 手机端（快捷条与上下文顾问）

安卓与 iOS 共用同一实现，行为对齐网页：最新一轮完成后，输入框上方出一行可横向滑动的按钮。规则按钮是「按推荐」加其右侧回复里的标号选项；顾问按钮是服务端顾问的 1–3 枚「反问／推进／换角度」，可多选，2 枚以上时有「全部／合并 N 条」；融合规则、徽标与多选拼装文本直接用共用纯逻辑，与网页一致。点「按推荐」把这三个字写进草稿后走输入框自己的 `handleSend`（与手打“按推荐”点发送等价）；回复选项与顾问一样可多选切换，填入「标号＋原文」（口径同网页）、光标放到末尾、不发送。手动改字就收起，退格回到生成文本也不重开，清空后重新出现且回到未选中；换轮（`runId` 变化）清零。手机端快捷条目前只看上游「Prompt suggestions」开关 `promptSuggestionsEnabled`，不看顾问开关：上游开关关、顾问开着时，手机上不出顾问按钮。

- 没有键盘 Tab/Esc；末尾一个小 × 收起本轮（按环境加 `runId` 记，跨重挂载保留，换轮重新出现）。长按按钮弹窗看全文（顾问的 `fill`、规则选项的说明）。
- 文件：`apps/mobile/src/features/threads/composerChoices/ComposerChoicesBar.cn.tsx`（外层判开关、最新一轮是否完成、是否已收起，内层以 `runId` 为 key 订阅回复文字与 `orchestrationEnvironment.v2.promptSuggestion`，只认 `runId` 与本轮一致的建议）、`composerChoicesGate.cn.ts`（取哪一轮、建议是否属于本轮、收起记录、改字后丢弃多选，带单测）。
- 共用逻辑的出口在上游 `packages/client-runtime/package.json` 多一条 `./composer-choices-cn`（4 行）；网页 `ChatComposer.tsx` 的 `isPromptAdvisorPayload` 改从这里导入（改 1 行 import 路径）。
- 手机端上游接线只有 `apps/mobile/src/features/threads/ThreadComposer.tsx` 一处：1 行 import，`ComposerSurface` 之前挂 `<ComposerChoicesBar>`（11 行）；在语音输入中、输入框隐藏、无操作权限或模型不可用时不显示。文案「Reply options」「Hide reply options」放在 `apps/mobile/src/i18n/translations-cn/*.json`（中文为「回复里的选项」「收起回复选项」，其他语言暂为英文原文）。
- 编码串不会出现在手机端：手机端此前没有任何 `promptSuggestion` 灰字，顾问串只在快捷条里解析。
- 局限：`LinkedThreadSheet` 的子会话输入框没有接入；手机端单测只覆盖纯逻辑，组件交互（点按、程序化填入后编辑器回显、「按推荐」发送）靠真机验收；没有网页那套 `offeredPromptSuggestion` 的“插话后未见的 run”细判，只按 `runId` 相等匹配。

## 上游薄接线与同步清单

### 上游文件改动（相对 `2f24a064c9`）

`apps/web/src/components/chat/ChatComposer.tsx`：最初接入插入 24 行（含 2 行 import）、改行 2 行；上下文顾问再加 1 行 import、`useComposerChoices` 多传 `promptSuggestion`、`offeredPromptSuggestion` 多一个 `isPromptAdvisorPayload` 条件；多选切换再在接线处净增减 +7/-8 行（`useComposerChoices` 多传 `prompt`、`showComposerChoices` 改读 `composerChoices.visible`、`<ComposerChoiceStrip>` 改传 `controller` 并整段替换输入框）；提示词优化另有 2 行 import、13 行 `usePromptRefiner(...)`、正文上方 `<PromptRefinerCard>`，以及底部左侧把附件按钮包进 `me-2 flex` 容器并加 `<PromptRefinerButton>`（原来没有附件按钮时该容器不渲染，现在始终渲染）。目录统一到 `promptAssistant/` 只改 import 路径，不增删业务逻辑行。

服务端上游薄接线（配置与设置面板不增加上游行数）：

| 文件                        | 改动                                                                                                                                                                               |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/server.ts` | 1 行 import，`layerMakeRoutes` 里加 `promptRefinerRouteLayer.pipe(Layer.provide(ProjectionStoreV2.layer))`（路由在建 layer 时取 `ProjectionStoreV2`，其余服务沿用全局提供）        |
| `AntigravityDriver.ts`      | 创建采样器并注册顾问，连同实例快照供自动优选看额度（`if (enabled)` 块，约 9 行）                                                                                                   |
| `ClaudeDriver.ts`           | 2 行 import；快照建好后 `if (enabled)` 块注册 Claude 顾问通道（约 12 行）                                                                                                          |
| `ClaudeTextGeneration.ts`   | 结尾把 runner 命名为 `runJson`，随 `fromRunner` 的结果一起返回（+4/-5 行），供顾问复用同一条隔离调用                                                                               |
| `ProviderSessionManager.ts` | 创建 `makePromptAdvisorService`、把 `promptSuggestions` 改成 `promptAdvisor.nativeSuggestions`，并把 `prompt_suggestion.updated` 的存储逻辑抽成 `storePromptSuggestion` 供两处共用 |

测试基础设施：`apps/web/test/fakeEnvironment.ts` 多一个 `promptSuggestion` 选项和对应订阅处理（6 行）。

`ChatComposer.tsx` 的接线位置：

| 位置                                                    | 动作                                                                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| import 区（`:305-316`）                                 | 插入 `ComposerChoiceStrip`、`useComposerChoices`、`isPromptAdvisorPayload`、`PromptRefinerBar`、`usePromptRefiner` 的 import                                                     |
| `const promptSuggestionSlot =`（约 `:2557`）            | 原 `offeredPromptSuggestion` 条件保留在 `promptSuggestionSlot`，`? promptSuggestion` 改成 `? { ghost: promptSuggestion }`                                                        |
| 其后（`:2569-2598`）                                    | 调用 `useComposerChoices(..., promptSuggestion, prompt)`、`showComposerChoices` 读 `composerChoices.visible`，`offeredPromptSuggestion` 过滤顾问串；其后 `usePromptRefiner(...)` |
| 输入框正文 `data-chat-composer-body` 之前（约 `:3861`） | 插入 `<ComposerChoiceStrip controller={composerChoices} ...>`（`onPick`/`onSend` 按 `0..promptRef.current.length` 整段替换）与 `<PromptRefinerCard>`                             |
| 底部左侧工具栏                                          | 附件按钮包进 `me-2 flex` 容器并加 `<PromptRefinerButton>`                                                                                                                        |

快捷条出现时灰字占位与 Tab 提示一并让位；上游的 Tab 填灰字、Esc 收灰字仍只管灰字。

### 同步上游时

- 上游改了 `offeredPromptSuggestion` 的条件：条件原样留在 `promptSuggestionSlot` 里，不必另抄。
- 上游改了 `usePromptSuggestion` 或 `offeredPromptSuggestion` 的出口：编码串的挡板只有 `ChatComposer.tsx` 里 `isPromptAdvisorPayload` 那一个条件，同步后要核对它仍在灰字之前生效，浏览器测试的“编码串损坏”用例会失败提醒。
- 上游改了 `promptSuggestions` 在 `ProviderSessionManager.ts` 传给 `openSession` 的位置：保持传 `promptAdvisor.nativeSuggestions`，否则有顾问时每轮会再被原生预测采样一次。
- 上游改了 `prompt_suggestion.updated` 的存储或 `MAX_PROMPT_SUGGESTIONS`：顾问通过 `storePromptSuggestion` 写同一个存储，两条路径要保持一致。
- 手机宽度的收起态（`isComposerCollapsedMobile`）不显示快捷条，点开输入框后才出现。
- Esc 收起快捷条时不收灰字；灰字在没有快捷条时照旧。
- 路由层建 layer 时多取一个 `ServerConfig`（拿 `stateDir` 并加载 `cn-prompt-advisor.json`）与 `Path`，二者由 `server.ts` 全局提供，不需要改接线；上游若让路由层拿不到 `ServerConfig`，HTTP 测试的 `serve()` 会先失败。
- `ChatComposer.tsx` 冲突：保留上游改动，再把上面的接线补回；`readDraft` 与 `replaceRange` 只依赖 `readComposerSnapshot`、`composerEditorRef.readSelectionRange` 与 `applyPromptReplacement(start, end, text, { expectedText })` 三个现成入口。
- 快捷键是键位命令 `composer.refine`，默认 `mod+shift+y`：上游 `mod+shift+e` 已是 `composer.effort`，所以不用 E。编辑区仍是文档级捕获监听（编辑器先于 React 处理按键），但按当前键位匹配（`isRefineShortcut` 读 `primaryServerKeybindingsAtom`），按钮提示也跟着键位显示，所以在设置 › 键位里改键即生效。上游接线三处各 1 行：`packages/contracts/src/keybindings.ts`、`packages/shared/src/keybindings.ts` 默认键位、`KeybindingsSettings.logic.ts` 标签；上游若占用 `mod+shift+y`，改默认键位那一行。
- 上游改了 `authenticateMediaRequest` 或 `resolveDeviceHubAccess`：两端必须同步，路由和客户端共用这套票据。
- 取消或加载中切模式会中断服务端正在跑的请求，温进程按既有语义销毁，下一次优化是冷启动。
- 内置提示词与清洗文字只在 `promptRefiner.cn.ts`（用户在设置页覆盖的指令存在配置里），改措辞时先跑 `promptRefiner.cn.test.ts`。
