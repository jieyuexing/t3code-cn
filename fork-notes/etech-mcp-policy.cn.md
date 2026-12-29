# etech-mcp 按需挂载策略

已登记的 `etech-mcp`（全局或项目配置 `enabled: true`）在 T3 默认不挂载到会话，只在确认当轮有业务需要时按需开启；未登记或已设 `enabled: false` 时不自动注入。

## 生效规则

- **显式覆盖优先**：线程覆盖 `threadOverrides.mcpServers["etech-mcp"]` 为 `true` / `false` 时始终优先；环境检测类路径（`McpSignIn.ts`）保留读取原始登记清单。
- **不按标签常驻**：会话分类标签已退役。历史 `ETECH`、`cn:auto:etech`、`cn:auto-visible:etech` 和 `cn:company` 只作公司资料保护，不挂载工具；要整个会话常开就用线程的显式开关。
- **当轮临时挂载**：直发用户消息含独立 `#etech` 或明确公司代码查询／业务请求时仅对当轮开启；普通提及、引用、代码块、行内代码、否定与元配置讨论，以及模型／系统／定时／转发消息不触发。
- **运行中追加**：本轮内本人直发的追加消息（含启动中排队、队列提升、续跑前各段）同样计入，下一轮自动关。后说的算数；明确说不用 etech-mcp 后，只有再写 `#etech` 才重开。提问的回答带着代理写的问题正文，追加时不计。
- **实际可用时点**：追加不会给正在运行的 provider 进程热加载 MCP。策略层（网关逐次校验、工具列表）立即按新结果判断；本轮进程启动时没带 `etech-mcp` 的，要到追加导致本轮重启或续跑时才拿得到。只在运行中追加 `#etech` 而没有重启时，本轮调不到，需在下一条新消息里再写。

## 改动与衔接

- 策略正本：`apps/server/src/mcp/etechMcpPolicy.cn.ts`（直发消息与 `#etech` 判定复用 `apps/server/src/orchestration-v2/autoTagReactor.cn.ts`）。
- 上游最小挂钩：`resolveAgentTools.ts`、`mcpGatewayPolicy.ts`、`McpGatewayHttp.ts`、`McpSignIn.ts`、`ws.ts`、`ProviderSessionManager.ts`、`CodexAdapterV2.ts`。
- 会话切换：`ProviderSessionManager` 在 `ensureThreadAttached` 每次开轮刷新 `McpProviderSessions`；`ClaudeAdapterV2` 靠既有 `claudeEffectiveQueryPolicyKey` 自动重启生效，`CodexAdapterV2` 按 MCP 工具与网关凭据指纹变化重载原生线程（`thread/unsubscribe` → `thread/resume`，同时覆盖所有 MCP 配置/凭据变更）；其余 provider（Cursor、OpenCode、Antigravity 等）中途按轮动态切换未单独验证。
- 既有 `enabled: true` 衔接与回退：用户 `settings.json` 保留 `enabled: true` 即作为“已登记且受按需策略管理”的资格开关，无需改配置；若回退上述策略挂钩代码，即自然恢复为按 `enabled: true` 常驻全开。

## 公司资料保护与自动归组

两件事分开做，都不再写可见标签（`autoTagReactor.cn.ts`，规则仍是 `<stateDir>/cn-auto-tags.json` 里 `tag` 为 `ETECH` 的条目；其他规则不再打标）。

- **后台保护**：命中宽规则（`titlePatterns`、`projectNamePatterns`、相对或绝对路径、命令、MCP 工具）或本人直发 `#etech` 时写隐藏标记 `cn:company`。委派子会话的规则命中同时保护根会话，`#etech` 只保护本会话。派发档位、跨机均衡、组主权限和会话精灵统一用 `@t3tools/contracts/threadTags` 的 `carriesCompanyData` 判断，旧标记组合同样算公司资料，历史记录不迁移。
- **分叉与子会话**：创建记录时就由 `inheritedThreadTags` 过滤旧自动分类及对应值、撤标和归组记录，旧公司信号归一成 `cn:company`；手动标签保留，研究线关联仍按原规则（分叉不带、子会话带）。历史会话不迁移。
- **保护先于归组**：写 `cn:grouped:etech` 时同一次更新补 `cn:company`，写不进就不归组。
- **自动归组**：第一次命中窄规则（`visibleTitlePatterns`、`visibleRelativePathPrefixes` 内的业务访问、命令、MCP 工具；命令只看 shell 代码，引号、注释、heredoc 里的字面量不算，分叉默认沿用的父标题也不算）时记 `cn:grouped:etech`，未分组的主会话尝试加入 ID 为 `etech` 的组，已有组沿用当前组名、图标和位置。只尝试一次：归组失败、之后手动移走或会话本来在别的组，都不再补。宽规则只保护，不归组。
- **不归组的旧状态**：已带 `ETECH`、`cn:auto:etech`、`cn:auto-visible:etech` 或 `cn:untag:etech` 的会话。
- **旧客户端**：仍可用 `thread.tag.set` 增删标签，增删 `ETECH` 或旧自动标记时服务端补 `cn:company`，移除 `cn:company` 的命令不生效（`companyTagGuard.cn.ts`）。`GET /api/cn/auto-tag-rules` 只返回受保护标签名，不下发匹配条件。
- **回退**：回退代码即恢复旧的打标与常驻行为，`cn:company` 与 `cn:grouped:etech` 可原样保留；归组命令 ID 按会话固定，已经发过归组命令的会话不会被旧代码再次归组。
