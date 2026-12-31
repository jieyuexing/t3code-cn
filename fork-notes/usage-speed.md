# 用量页 Speed 分段

用量页顶部分段控件在 Cost、Tokens、Limits 之后多一段 Speed：按 模型 × 通道（provider）× 速度档（fast、ultrafast 单列）排行本机实测的输出速率，沿用页面的时段选择（最长 90 天）。上游文件只做插入，逻辑在 fork 自有文件。

## 口径

- 单次请求速率 = 输出 token（含思考）÷ 单次模型请求的墙钟耗时（含首字等待、网络与排队）。输出 <100 token、耗时不在 0.5–900 秒内的请求不计。
- 主指标是输出 ≥1000 token 请求的速率中位数；辅助是输出 ≤300 token 请求的耗时中位数、全部请求的速率中位数、各自样本数。长输出样本 <20 标「样本少」（斜纹条）；没有长输出样本的排在最后，条用全部请求速率画。
- 同一模型的变体并成一行（`shared/usageSpeed.ts` 的 `speedModel`，分组键与派发评分共用）：Antigravity 的模型名带 effort（`-high` 等）或路由（`-trial`）后缀时剥掉，分组键是 provider × 归一后的 model × 档。依据（本机 Antigravity 会话库只读探针）：带 `gemini-4-argon-trial` 的 767 条 generation 元数据，字段 21 全是 Argon 自己的名字（`Gemini 4 Argon (High)`、`gemini-4-argon-high`、`-low`），其中 71 条 `modelId` 为 1417（读取器 `MODEL_IDS` 里的 gemini-4-argon），其余 696 条为 326，326 同样出现在 Hydrogen 记录上，不区分模型；step 元数据只有 `gemini-4-argon-high` 一个名字，trial 只出现在 generation 的字段 19。读取器取第一个具体名，同一批请求因此按记录来源散成 Argon (high) 与 Argon Trial 两行，Hydrogen 同因（字段 19 `gemini-4-hydrogen`、字段 21 `…-high`）。其他通道的后缀是模型 id 的一部分，不剥；`-thinking`、`-tiered` 等路由变体没有同一模型的证据，不剥。输出行的 `model` 是归一后的 id，展示名不再带 “(high)”。
- 页面默认折叠样本少的行：长输出样本 <20（`lowSample`，含没有长输出样本的行）的行排在列表末尾、收在「另有 N 个样本少的行」开关下（展开状态是组件本地状态，不持久化；文案按界面语言中／英）；样本攒够后自动回到正常排行，没有退役名单。所有行都不足 20 时不折叠（`splitSparseRows`，页面与分享图默认值共用）。
- 中位数不能跨来源合并，所以服务端每行（provider × model × 档 × sourcePath）下发三份稀疏对数直方图（相邻桶比 1.02，中位数误差 ≤1%）：`UsageSummary.requestSpeed`（`packages/contracts/src/usageSpeed.ts`）。客户端 `usageMerge` 按与 bucket 相同的来源归属过滤后再加直方图。可选字段，不升 `USAGE_CONTRACT_VERSION`；旧服务端没有该字段时页面显示“没有计时请求”，旧客户端忽略它（`usageSpeed.test.ts` 用去掉字段的旧 schema 解码验证）。
- 「派发成功」列：可选服务端设置 `usageDispatchScoresPath`（settings.json，默认空；空则整列不显示）指向总仓的派发评分 JSONL，只读解析（`apps/server/src/usage/dispatchScores.ts`），随 `UsageSummary.dispatchScores` 下发。成功公式 `accepted && !falseReport && !scopeViolation && stoppedOnDenial !== false && reworkRounds <= 1` 的 owner 是总仓 `host/packages/controller/docs/QUOTA-DISPATCH.md`，这里是照抄，那边改了要同步。按 provider/model 合并 effort 与 tier；评分里的 `claudeAgent` 记作 claude、`deepseek` 对应 OpenCode 通道；Antigravity 用量模型带的 `-high` 等 effort 后缀在匹配时去掉。统计的是全部历史，不随时段变。文件有无法解析的行时整份不显示（不给残缺计数）。多个环境各读一份时按模型取记录数最大的一份，不叠加。

## 各家耗时取法

| provider     | 起点 → 终点                                                                                                                               | 落点                                                                                                                                                                                                                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code  | 消息前最后一条 `type=user` 条目（提示或 tool_result；attachment 等不算）→ 同一 `message.id` 最后一块的时间戳                              | `claudeUsage.ts` 加了扫描状态 `lastUserMs`（Claude 读取器原先无状态）；`usageMarkers` 加 `"type":"user"`                                                                                                                                                                                 |
| Codex        | 上一条用户消息／`task_started`／`*_call_output` → 本次最后一个模型输出项（reasoning、function_call、custom_tool_call、assistant message） | `codexUsage.ts`：状态加 `requestStartMs`、`callStartMs`、`lastOutputMs`（`optionalKey`）；`token_usage_record` 与 `token_count` 出账时取走，每个带 info 的 `token_count`（含重复项）都清；补账的 `unreported` 不盖。`response_item`、`task_started` 行用前缀正则判断，不做整行 JSON 解析 |
| OpenCode     | `time.created` → `time.completed`                                                                                                         | `packages/provider-opencode/src/server/usage.ts`，输出 = output + reasoning                                                                                                                                                                                                              |
| Antigravity  | 规划步骤（step_type 15）元数据字段 1 → 字段 7                                                                                             | `antigravityUsageReader.ts`：只给单次 usage 的步骤盖（重试共用一个跨度，不盖）；合并时保留带跨度的那份                                                                                                                                                                                   |
| Pi           | `message.timestamp` → `+ message.durationMs`（缺 `durationMs` 时回退到 `entry.timestamp`）                                                | `packages/provider-pi/src/server/usage.ts`：只给 `role === "assistant"` 盖；`toolResult` / `compaction` / `branch_summary` / `usage` 不盖                                                                                                                                                |
| Grok         | 未接                                                                                                                                      | 读取器只读 `updates.jsonl`，时间戳是整秒，`turn_completed.usage` 没有 `modelCalls`，分不出单次调用的轮次；不用 `user_message_chunk → turn_completed` 近似                                                                                                                                |
| Cursor、Muse | 未接                                                                                                                                      | 没有单次请求起止                                                                                                                                                                                                                                                                         |

同一消息的多个副本合并（`mergeUsageCopies`、`dedupeWithinFile`）取首份的起点、最大的终点；Claude advisor 记录不盖耗时。

## 长期积累

扫描缓存当前为 v25（`usage-scan-cache-v25.json`，上游 v23 的文件格式让 Claude 分叉副本引用原记录，旧版读不了，所以另起新号；共用记录前也比对 `request` 起止；v24 及更早版本入旧文件清单；同步时上游若用了同号，取更大的号并补旧文件名）：v18 起 Claude 与 Codex 旧条目标 legacy 触发一次性重读，v20 将 `pi` 旧条目（`version < 20`）标 legacy 触发一次性重读以补上 `request` 耗时跨度，已删日志的缓存记录仍保留。缓存按文件 mtime 只留 92 天（`CACHE_RETENTION_DAYS`），源日志被清理后已解析记录仍在，但最多留到那份日志最后写入后 92 天；升级前就只剩缓存的已删日志没有耗时。想真正长期积累，要么单独把 `requestSpeed` 按日落盘（新持久化），要么抬高留存天数（同时影响 Cost），本次没做。OpenCode、Antigravity 读的是各自数据库，保留期由它们决定。

## 上游文件改动

约 268 行插入、32 行改行（含 `CommandPalette.tsx` 一个词的改动被格式化成多行）：

| 文件                                                                                                                                         | 挂的是什么                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `packages/provider-core/src/server/usage.ts`                                                                                                 | `UsageRecord.request` 与 `UsageRequestSpan`                                           |
| `packages/contracts/src/{index,keybindings,settings,usage}.ts`                                                                               | 导出、`usage.speed` 命令、`usageDispatchScoresPath`、`requestSpeed`、`dispatchScores` |
| `packages/shared/{package.json,src/keybindings.ts,src/usageMerge.ts}`                                                                        | 子路径导出、默认键 `s`、按归属合并并排名                                              |
| `apps/server/src/usage/{usageAggregation,usageScanCache,UsageService}.ts`                                                                    | `#accumulate` 里累加直方图、副本合并带起终点、缓存 v20、读派发评分                    |
| `apps/server/src/provider/Drivers/{claudeUsage,codexUsage,antigravityUsageReader}.ts`、`packages/provider-{opencode,pi}/src/server/usage.ts` | 各家耗时（上表）                                                                      |
| `apps/web/src/components/usage/{UsagePage,usageShortcuts,usagePagePreferences}.tsx`、`CommandPalette.tsx`                                    | Speed 分段、偏好枚举、命令面板搜索词                                                  |

fork 自有新文件：`contracts/src/usageSpeed.ts`、`shared/src/usageSpeed.ts`、`provider-pi/src/server/usageRequestSpan.cn.ts`、`server/src/usage/{usageSpeedRows,dispatchScores}.ts`、`web/src/components/usage/{UsageSpeed.tsx,usageSpeedView.ts}` 及各自测试。

## 分享图（已移出）

分享图已从 fork 移出（用户 12-11：“用量页的分享图 很久不分享了 可以做成 skill 存在哪里 算是 T3 数据分享的一部分”），现在由 `modelpace speed --format png` 出，数据可经 `--source t3` 读本机 T3 的用量，用法与撤回办法见总仓 `host/docs/FORKS.md` 分享图条。页面表格仍用的展示名规则 `modelDisplayName` 留在 `usageSpeedView.ts`。

## 速度开销

加 Speed 前后在本机真实日志（Claude 约 6.2 GB、Codex 约 1.1 GB，30 天窗口）上，同一台机器、独立状态目录、`UsageService.readSummary` 的实测：

| 场景                                 | 加 Speed 前 | 加 Speed 后（main）                 | 优化后 |
| ------------------------------------ | ----------- | ----------------------------------- | ------ |
| 无缓存冷扫 30 天                     | 6.5 s       | 9.2 s                               | 7.2 s  |
| 重启后首次请求（缓存已落盘，无变化） | 0.33 s      | 0.40 s                              | 0.36 s |
| 同一进程再次请求                     | 0.22 s      | 0.28 s                              | 0.26 s |
| summary 体积（30 天）                | 95 KB       | 131 KB（其中 `requestSpeed` 35 KB） | 同左   |

多出来的冷扫时间几乎都在 Claude 的 `user` 行：为取请求起点，原先被标记门槛跳过的 tool_result 大行现在都要读。优化是给 `TranscriptUsageFormat` 加可选的 `parseBytes`（读取器在解码与门槛之前先问一次，上游 `usageTranscriptReader.ts` 插 5 行、`provider-core` 插 2 行），Claude 用它直接在字节上找 `type`、`uuid` 后紧跟的 `timestamp`，不解码整行；形状对不上就退回完整解析。`UsageSpeedAccumulator` 也不再每条记录 `JSON.stringify` 取行键。

升级到 v18 的一次性代价：缓存里 Claude、Codex 旧条目全标 legacy，首次请求要把窗口内的日志重读一遍补上起止（实测 30 天约 4.4 s，90 天窗口再约 7.8 s，主要是 Codex 归档），之后落盘即回到上表的重启数字。这一步无法省：没有重读就没有起止数据。

## 同步上游时

请求耗时的缓存尾段由 `apps/server/src/usage/usageScanCacheRow.cn.ts` 编解码。fork v25 用下标 14、15 保存请求起止，16 保存模型调用次数。上游 v23 将调用次数放在 14，直接用 fork 读取上游原版 v23 可能跳过 Grok 多次调用行。核对新版时要区分两边的历史文件，先对照尾段、默认值和旧版重读条件，再验证读回和增量写入。改动只收拢现有逻辑，保留 v25 格式，不迁移旧缓存。

`usageAggregation.ts` 的用量桶按时间、提供方、模型和来源分开。相同请求去重后仍归第一份副本选定的桶，预聚合记录交给 `UsageSpeedAccumulator.addRecords`。同步后从仓库根运行 `vp test run apps/server/src/usage/{usageAggregation,usageScanCache,usageRequestSpeed,UsageService}.test.ts`，核对跨来源去重、计费、速率与历史记录读回。

`usageScanCache.ts` 的版本号与旧文件清单要接着上游往后排；Claude 的 `usageMarkers` 若上游改了，保留 `"type":"user"`。`mergeUsageCopies` 若上游加了新字段，保持 `request` 取首起点、最大终点。

## 已知局限

Speed 段的页面文案（含折叠开关）已走 `<T>`／`gt`，词表只在 11 个语言文件末尾追加，中文已译，其余语言是英文种子。`antigravityRateModel` 的变体后缀表里没有 `-trial`，Cost 对 Argon Trial 记录怎么查价没核实，本次不动 Cost 与服务端扫描口径。

## 未做

移动端没有 Speed 分段（`UsageRouteScreen.tsx` 的视图枚举与列表要单独做 RN 界面，本机无法验证）；`usageDispatchScoresPath` 只能改 settings.json，没有设置页入口；部分扫描（`partial`）里的增补 bucket 对应的速度行不合并。

---

# 用量页 Limits 周满额 API 估算

Limits 分段每个周窗口卡片（`PoolWindowCard`）在满足条件时追加一行估算：「满额≈$X/周 · 约$Y/月（API 估算）」（英文：`Full week ≈ $X/wk · ~$Y/mo (API est.)`），用于按本机真实用量推算该订阅周窗口打满时的 API 美元折合值。

## 口径

- 窗口起点 = `resetsAt − windowDurationMins`；花费 = 起点到现在该账号对应 `UsageProviderKind` 在窗口模型范围内的 `costUsd` 之和（与 Cost 分段复用同一套 buckets、定价及多环境去重）。
- 满额/周 = `花费 ÷ (usedPercent / 100)`；月 = `周 × 30 / 7`（未舍入周值乘 `30/7` 再按整美元四舍五入）。只对 `kind === "weekly"` 的窗口计算，5 小时/月/其他窗口不算。
- 低占用屏蔽：`usedPercent < 10` 不显示数字（避免刚重置窗口小分母放大噪声）；本机窗口内无花费（`costUsd <= 0`）也不显示数字。
- 下限提示：分子仅来自本机扫描日志（及已连接环境），`usedPercent` 为账号级（含其他机器或官方客户端），Tooltip 写明「按本机记录估算，账号在别处也用时偏低」。
- 11-24 本机基准：`claudeAgent`（`claude`）周窗口 `usedPercent = 21%`、花费 `$1432.22` → `≈$6,820/周 · 约$29,229/月`；`grok` 周窗口 `81%`、花费 `$35.43` → `≈$44/周 · 约$187/月`。

## driver 映射、多账号与模型范围

- **显式映射（`driverUsageProvider`）**：`claudeAgent → claude`、`codex → codex`、`grok → grok`、`antigravity → antigravity`、`cursor → cursor`、`opencode → opencode`、`pi → pi`、`muse → muse`；`fx` / `kiro` / `acpRegistry` 无用量来源，返回 `null`（不显示）。
- **多账号处理**：`antigravity` 除各实例 `<stateDir>/providers/antigravity/<sha256(instanceId)>/antigravity-acp/conversations` 外，还会扫描共享 `dataRoots`（如 `~/.gemini/antigravity-cli/conversations`），且 `UsageBucket` 仅带 `sourcePath`、不含 `instanceId` 或账号标识，CLIProxyAPI 账号更无本地目录。因此同一 driver 出现多个账号/实例（`countDistinctDriverAccounts > 1`）时无法可靠归属，不显示数字，仅显示「多账号共用本机用量记录，暂不按账号估算」。
- **窗口模型范围（`UsageWindowModelScope`）**：`packages/contracts/src/providerUsageLimits.ts` 在 `ServerProviderUsageWindow` 新增可选字段 `modelScope`（不升 `USAGE_CONTRACT_VERSION`）：
  - `claudeUsageLimits.ts`：`seven_day` 标 `all`；`seven_day_fable`/`opus`/`sonnet`/`haiku` 标前缀匹配 `claude-<family>-`。
  - Antigravity：上游 5258（#43026）删除了 `antigravityUsageLimits.ts`，不再从 Google 内部接口读额度，fork 原先在它上面加的窗口范围随之删除，Antigravity 实例当前没有额度窗口。补回另开一条线（11-26 用户选“C”），方案在总仓 `.local/tmp/t3code-cn/1126-antigravity-quota-restore/`。
  - `opencode` 的 `go_weekly` 与其他范围不明且非账号全模型的窗口不设 `modelScope`，估算器返回 `unknownScope`、不显示数字。

## 取数方式与契约边界

不修改 `UsageService`、不新增服务端 RPC、不升 `USAGE_CONTRACT_VERSION`：前端 `planWeeklyWindowUsageSlices` 将 `[windowStartMs, now)` 拆成零重叠的两部分复用现有 `server.getUsageSummary`：

1. 起点当天若不在本地零点，按 `resolution: "hour"` 取 `[windowStartMs, nextDayMidnightMs)`（若跨 25h DST 回退日自动按 24h 分段，恒满足服务端 `<= 24h` 校验）；
2. 次日至今天按 `resolution: "day"` 合并为一次天粒度查询，各窗口按自身 `[nextDay, endDay]` 与模型范围累加，并经过 `mergeAnsweredUsage` 跨环境去重。

## 上游改动与未做

- 上游文件最小插入：`packages/contracts/src/providerUsageLimits.ts`（+13）、`packages/provider-core/src/server/usageLimits.ts`（+31/-10）、`apps/server/src/provider/claudeUsageLimits.ts`（+15/-2）及其单测、`apps/web/src/state/usage.ts`（+1/-1 导出 `usageByWindowAtom`）、`apps/web/src/components/usage/{UsageLimits,UsageLimitsPooled,UsagePage}.tsx`（+7/-1、+19/-2、+12/-1）。
- 文案沿用 `usage-speed` 先例，放在 `weeklyApiEstimateModel.cn.ts` 按 `useLocale()` 切中英文，不改动 `apps/web/src/i18n/translations/*.json`，在文案分支局部加 `oxlint-disable t3code/no-untranslated-copy` 保持 `check:changed` 零报错。
- 未做：移动端（`apps/mobile` Limits 界面）未做；订阅月费与回本倍数未做。

---

# 会话内回合输出速率（回复底栏 + 会话详情卡）

在 Web / Desktop 会话界面两处展示回合实测输出速率，零后端改动、不做流式字符估算（用户 12-03 定「A + B，零估算噪声」）：

- **A. 助手回复底栏（`AssistantTurnSpeed.cn.tsx`）**：挂在 `TimelineAssistantRows.tsx` 的 `AssistantMessageMeta` 时间戳后，显示 `· <rate> tok/s`（沿用原生规则：末条常驻、历史条悬停显）；Tooltip 列出输出 tokens、含思考 tokens（`>0` 时）、整轮耗时、模型名及口径说明。
- **B. 右上角会话详情卡（`ThreadDetailsSpeed.cn.tsx`）**：挂在 `ThreadDetailsPanel.tsx` 的 `ThreadDetailsBlocks` 下方，复用 `ThreadDetailsSection` + `UsageRow`（`opensUsage` 跳 `/usage`）；草稿或无有效已完成回合时隐藏。展示最近一轮速率，多于 1 轮时 Tooltip 额外给出本会话加权均速。

## 口径与性能

- 数据全部来自客户端投影 `providerTurns`（无新 RPC、不改 `packages/contracts/` 与 `settings.ts`）：仅统计 `status === "completed"`、`promptDropped !== true`、`turnTokenUsage?.localCommand !== true`、输出 token（`turnTokenUsage?.outputTokens ?? tokenUsage?.outputTokens`）`> 0` 且耗时在 `[500ms, 1h]` 内的回合；中断、缺 token（如 Grok）、耗时为 `0` 或超界回合一律直接隐藏。
- 单轮速率按整轮墙钟耗时计算（含思考与工具等待），Tooltip 明确注明口径；会话均速仅汇总有效已完成回合，按 `sum(outputTokens) ÷ sum(elapsedSec)` 加权，无效回合分子分母同步剔除。
- 细粒度订阅：`turnSpeed.cn.ts` 基于 `environmentThreadDetails.quietThreadAtom` 构建 `assistantTurnSpeedAtom` / `threadSpeedSummaryAtom` 并做结构相等比较，避免流式文本与其他回合更新触发已完成回复行重渲染。
- 文案与 `weeklyApiEstimateModel.cn.ts` 同例，按 `useLocale()` 切中英文，不改动上游 `translations/*.json`。

## 上游改动与未做

- 上游文件仅 2 处 4 行薄接线：`apps/web/src/components/chat/TimelineAssistantRows.tsx`（+2）、`apps/web/src/components/chat/ThreadDetailsPanel.tsx`（+2）；全部逻辑、组件与测试在 `apps/web/src/components/chat/{turnSpeed.cn.ts,turnSpeed.cn.test.ts,AssistantTurnSpeed.cn.tsx,AssistantTurnSpeed.cn.browser.test.tsx,ThreadDetailsSpeed.cn.tsx,ThreadDetailsSpeed.cn.browser.test.tsx}`。
- 开关：设置 › 通用 › Display「显示回合速率」（本机 `localStorage` 的 `t3code-cn:show-turn-speed:v1`，默认开），关掉后两处都不显示；开关在 `apps/web/src/cn/settings/`，上游只多 1 行挂载。
- 未做：移动端（`apps/mobile`）会话界面未做；只读访客页（无 `threadRef`）不显示；未做生成中字符估算与模型选择器历史中位徽章。
