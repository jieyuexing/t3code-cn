# etech-mcp 按需挂载策略

已登记的 `etech-mcp`（全局或项目配置 `enabled: true`）在 T3 默认不挂载到会话，只在确认当轮或当前会话有业务需要时按需开启；未登记或已设 `enabled: false` 时不自动注入。

## 生效规则

- **显式覆盖优先**：线程覆盖 `threadOverrides.mcpServers["etech-mcp"]` 为 `true` / `false` 时始终优先；环境检测类路径（`McpSignIn.ts`）保留读取原始登记清单。
- **常驻到摘标**：线程带有可见用户标签 `ETECH` 时保持挂载；历史遗留 `ETECH + cn:auto:etech` 与后台保护标记 `cn:company` / `cn:untag:etech` 不触发。
- **当轮临时挂载**：直发用户消息含独立 `#etech`（兼消首条消息与 `AutoTagReactor` 的竞态）或明确公司代码查询／业务请求时仅对当轮开启；普通提及、引用、代码块、行内代码、否定与元配置讨论，以及模型／系统／定时／转发消息不触发。

## 改动与衔接

- 策略正本：`apps/server/src/mcp/etechMcpPolicy.cn.ts`（复用了 `apps/server/src/orchestration-v2/autoTagReactor.cn.ts` 的直发消息与 `#etech` 判定）。
- 上游最小挂钩：`resolveAgentTools.ts`、`mcpGatewayPolicy.ts`、`McpGatewayHttp.ts`、`McpSignIn.ts`、`ws.ts`、`ProviderSessionManager.ts`、`CodexAdapterV2.ts`。
- 会话切换：`ProviderSessionManager` 在 `ensureThreadAttached` 每次开轮刷新 `McpProviderSessions`；`ClaudeAdapterV2` 靠既有 `claudeEffectiveQueryPolicyKey` 自动重启生效，`CodexAdapterV2` 按 MCP 工具与网关凭据指纹变化重载原生线程（`thread/unsubscribe` → `thread/resume`，同时覆盖所有 MCP 配置/凭据变更）；其余 provider（Cursor、OpenCode、Antigravity 等）中途按轮动态切换未单独验证。
- 既有 `enabled: true` 衔接与回退：用户 `settings.json` 保留 `enabled: true` 即作为“已登记且受按需策略管理”的资格开关，无需改配置；若回退上述策略挂钩代码，即自然恢复为按 `enabled: true` 常驻全开。
