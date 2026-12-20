# 保留的非插件 fork 模块（原插件宿主已拆除）

原自建插件宿主运行时（子进程、服务转发、视图沙箱 iframe、Agent `plugin_services`/`plugin_call` 工具、插件安装/同意/缓存管理）已在 `cn/remove-plugin-host` 分支彻底拆除，同时保留并解耦了此前寄居在其目录下的非插件功能：

| 模块             | 现行路径                                                                                             | 说明                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 浏览器工具函数   | `apps/web/src/browser/browserTab.ts`、`composerQuote.ts`（+ `packages/shared/src/composerQuote.ts`） | 线程内置浏览器开标签与网页引文（`quote:` 评论项及 `web-quote` Agent 投影）                                                                                                               |
| 左侧栏分桶与标签 | `apps/web/src/cn/sidebarTabs/`                                                                       | 侧栏标签过滤条、自动标签规则与标签筛选                                                                                                                                                   |
| 详情卡 Plan      | `apps/web/src/cn/threadPlan/`                                                                        | 详情卡顶部 `todo_list` 计划进度区与 `useThreadPlanProgress`                                                                                                                              |
| 提示词助手与设置 | `apps/web/src/cn/promptAssistant/`、`apps/web/src/cn/CnAssistantSettings.tsx`                        | 快捷选项条、Prompt Refiner、上下文顾问与会话推进小精灵（设置路由 `/settings/assistant`）                                                                                                 |
| 右侧应用栏       | `apps/web/src/cn/rail/`、`apps/server/src/http/cnRailHttp.cn.ts`                                     | 内置面板固定/排序/溢出弹层与开关；独立持久化到 `<stateDir>/cn-rail.json`（`GET/PUT /api/cn/rail`），首次缺失时只读回退旧 `<stateDir>/plugins/rail.json` 并过滤 `plugin`/`web`/`needsYou` |
| 浏览器伴随层壳   | `apps/web/src/browser/companion/`                                                                    | 保留布局壳与 `direct-feed` 预留，移除插件视图适配器对插件宿主的依赖                                                                                                                      |

## 侧栏标签状态点

网页与桌面端在未选中的标签旁显示该标签会话的最高优先级状态（需要处理 → 失败 → 已完成未看 → 处理中）。统计沿用过滤条的标签归属，包含自动标签并尊重撤标，悬停提示同优先级的会话数。颜色和动效读取上游 `resolveThreadStatusPill`，以其源消息键区分非动态状态，上游文件改动 0 行。撤回时用 `git revert` 回退 `feat(web): 在侧栏标签显示会话状态点` 提交。

## 剩余上游挂载点（不含已拆除的插件宿主）

- 应用栏：`apps/web/src/components/ChatView.tsx`
- 详情卡 Plan：`apps/web/src/components/chat/{threadDetailsItems.ts,ThreadDetailsPanel.tsx,ThreadDetailsCard.tsx,TimelineWorkGroupRows.tsx}`
- 网页引文：`apps/web/src/lib/composerContextRecords.ts`、`apps/web/src/components/composerContextPresentation.tsx`、`apps/web/src/components/chat/UserMessageContextChips.tsx`、`packages/shared/{package.json,src/composerContextReferences.ts,src/composerContextReferences.test.ts}`
- 侧栏分桶：`apps/web/src/components/{Sidebar.tsx,sidebar/SidebarThreadRow.tsx,Sidebar.search.browser.test.tsx}`
- 提示词助手：`apps/web/src/components/chat/ChatComposer.tsx`
- 助手设置页：`apps/web/src/components/settings/{SettingsSidebarNav.tsx,settingsSearch.ts}`、`apps/web/src/routes/_chat.settings.assistant.tsx`、`apps/web/src/routeTree.gen.ts`
