# etech-mcp 按需挂载策略

已登记的 `etech-mcp`（全局或项目配置 `enabled: true`）在 T3 默认不挂载到会话，只在确认当轮或当前会话有业务需要时按需开启；未登记或已设 `enabled: false` 时不自动注入。

## 生效规则

- **显式覆盖优先**：线程覆盖 `threadOverrides.mcpServers["etech-mcp"]` 为 `true` / `false` 时始终优先；环境检测类路径（`McpSignIn.ts`）保留读取原始登记清单。
- **常驻到摘标**：线程带有本人手动的可见标签 `ETECH` 时保持挂载；规则自动打的 `ETECH + cn:auto-visible:etech`、历史遗留 `ETECH + cn:auto:etech` 与后台保护标记 `cn:company` / `cn:untag:etech` 不触发。
- **当轮临时挂载**：直发用户消息含独立 `#etech`（兼消首条消息与 `AutoTagReactor` 的竞态）或明确公司代码查询／业务请求时仅对当轮开启；普通提及、引用、代码块、行内代码、否定与元配置讨论，以及模型／系统／定时／转发消息不触发。

## 改动与衔接

- 策略正本：`apps/server/src/mcp/etechMcpPolicy.cn.ts`（复用了 `apps/server/src/orchestration-v2/autoTagReactor.cn.ts` 的直发消息与 `#etech` 判定）。
- 上游最小挂钩：`resolveAgentTools.ts`、`mcpGatewayPolicy.ts`、`McpGatewayHttp.ts`、`McpSignIn.ts`、`ws.ts`、`ProviderSessionManager.ts`、`CodexAdapterV2.ts`。
- 会话切换：`ProviderSessionManager` 在 `ensureThreadAttached` 每次开轮刷新 `McpProviderSessions`；`ClaudeAdapterV2` 靠既有 `claudeEffectiveQueryPolicyKey` 自动重启生效，`CodexAdapterV2` 按 MCP 工具与网关凭据指纹变化重载原生线程（`thread/unsubscribe` → `thread/resume`，同时覆盖所有 MCP 配置/凭据变更）；其余 provider（Cursor、OpenCode、Antigravity 等）中途按轮动态切换未单独验证。
- 既有 `enabled: true` 衔接与回退：用户 `settings.json` 保留 `enabled: true` 即作为“已登记且受按需策略管理”的资格开关，无需改配置；若回退上述策略挂钩代码，即自然恢复为按 `enabled: true` 常驻全开。

## 自动可见 ETECH

后台保护 `cn:company` 与可见 `ETECH` 分开记账，已有保护不挡后续的可见标签。

- **自动触发**（`autoTagReactor.cn.ts`）：只在发生的会话上打 `ETECH` + `cn:auto-visible:etech`，不经父子关系传给根会话，fork 与委派子会话也不继承。触发条件是：标题命中 ETECH 规则的 `visibleTitlePatterns`（可选字段，缺省时标题永不触发可见标签，只由 `titlePatterns` / `projectNamePatterns` 给 `cn:company`），或访问 `visibleRelativePathPrefixes` 指定的业务目录（缺省时相对路径只触发后台保护）、命令（只看 shell 代码，引号、注释、heredoc 里的字面量不算）、MCP 工具。
- **自动分组**：首次自动写上可见 ETECH 后，未分组的主会话尝试加入 ID 为 `etech` 的组。已有组沿用当前组名、图标和位置。之后手动移走不再补回。关联的子会话不自动加入，分组失败时继续保留标签和后台保护。
- **不触发**：普通文字提及、项目名、通用词、仅父子关系、分叉默认沿用的父标题、旧隐藏标记（`ETECH + cn:auto:etech`）。旧隐藏标记保持不显示，自动逻辑不改它。
- **撤标优先**：在管理弹窗（web、mobile）移除 ETECH 会写 `cn:untag:etech`，之后规则不再补回，`cn:company` 保留；再次手动添加或在消息里写 `#etech` 才清除撤销记录。
- **手动提升**：在标签框输入已有的自动 ETECH 并提交，或在消息里写 `#etech` 会清掉 `cn:auto-visible:etech`，标签变为手动，MCP 随之常驻。
- **为何另起标记**：`cn:auto:` 前缀下的 ETECH 是旧版隐藏标记，客户端按它隐藏；自动可见标签换用 `cn:auto-visible:`，才能正常显示且不让 MCP 常驻。
