# 内置定制模块与上游接入点

原自建插件宿主运行时（子进程、服务转发、视图沙箱 iframe、Agent `plugin_services`/`plugin_call` 工具、插件安装/同意/缓存管理）已在 `cn/remove-plugin-host` 分支彻底拆除，同时保留并解耦了此前寄居在其目录下的非插件功能：

| 模块             | 现行路径                                                                                             | 说明                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 浏览器工具函数   | `apps/web/src/browser/browserTab.ts`、`composerQuote.ts`（+ `packages/shared/src/composerQuote.ts`） | 线程内置浏览器开标签与网页引文（`quote:` 评论项及 `web-quote` Agent 投影）                                                                                                               |
| 公司资料小盾牌   | `apps/web/src/cn/companyShield/`                                                                     | 会话标题旁的只读盾牌与悬停卡说明，只按该会话自己持久保存的标记走 `carriesCompanyData`，不提供开关                                                                                        |
| 详情卡 Plan      | `apps/web/src/cn/threadPlan/`                                                                        | 详情卡顶部 `todo_list` 计划进度区与 `useThreadPlanProgress`                                                                                                                              |
| 提示词助手与设置 | `apps/web/src/cn/promptAssistant/`、`apps/web/src/cn/CnAssistantSettings.tsx`                        | 快捷选项条、Prompt Refiner、上下文顾问与会话推进小精灵（设置路由 `/settings/assistant`）                                                                                                 |
| 右侧应用栏       | `apps/web/src/cn/rail/`、`apps/server/src/http/cnRailHttp.cn.ts`                                     | 内置面板固定/排序/溢出弹层与开关；独立持久化到 `<stateDir>/cn-rail.json`（`GET/PUT /api/cn/rail`），首次缺失时只读回退旧 `<stateDir>/plugins/rail.json` 并过滤 `plugin`/`web`/`needsYou` |
| 浏览器伴随层壳   | `apps/web/src/browser/companion/`                                                                    | 保留布局壳与 `direct-feed` 预留，移除插件视图适配器对插件宿主的依赖                                                                                                                      |

## 同步上游时

先对照本轮上游实际提供的接口。现有定制随客户端和服务端构建，不依赖插件安装目录。上游 [实验插件分支](https://github.com/pingdotgg/t3code/pull/40222) 的清单和生命周期仍可能变化。[自定义前端](../docs/user/custom-frontends.md) 替换整套 Web 界面，使用内置功能无须切换前端。

- 侧栏分组、研究会话与组主菜单由 `apps/web/src/components/sidebar/threadMenuExtras.cn.ts` 组合。上游入口保留权限和可见性判断。更新菜单时同时检查行菜单和会话操作菜单，避免只留一个入口。回归可运行 `vp run scenarios --target web research-threads-stay-with-their-main-thread research-follows-changes-from-another-device research-drag-yields-to-other-drops`。
- 固定浏览器的关闭与悬浮逻辑归 `apps/web/src/browser/pin/usePinnedBrowserHost.cn.ts`，聊天视图只调用它。
- 线程笔记已于 2027-01-01 按用户要求移除。此前写下的内容仍留在各客户端本机：Web 与桌面在 localStorage 的 `thread-notes:v1:` 键，手机在应用文档目录的 `thread-notes-v1-<摘要>.txt`，现版本不再读取。

## 上游挂载点

- 应用栏：`apps/web/src/components/ChatView.tsx`
- 详情卡 Plan：`apps/web/src/components/chat/{threadDetailsItems.ts,ThreadDetailsPanel.tsx,ThreadDetailsCard.tsx,TimelineWorkGroupRows.tsx}`
- 网页引文：`apps/web/src/lib/composerContextRecords.ts`、`apps/web/src/components/composerContextPresentation.tsx`、`apps/web/src/components/chat/UserMessageContextChips.tsx`、`packages/shared/{package.json,src/composerContextReferences.ts,src/composerContextReferences.test.ts}`
- 公司资料小盾牌：`apps/web/src/components/{ChatView.tsx,chat/ChatHeader.tsx,chat/ThreadSubagentsPanel.tsx,chat/ThreadRelationshipsControl.tsx,chat/ThreadLineageWorkflowRow.tsx,chat/WorkflowOpeningBlock.tsx,settings/ArchivedThreadsPanel.tsx,sidebar/SidebarThreadRow.tsx}`
- 提示词助手：`apps/web/src/components/chat/ChatComposer.tsx`
- 助手设置页：`apps/web/src/components/settings/{SettingsSidebarNav.tsx,settingsSearch.ts}`、`apps/web/src/routes/_chat.settings.assistant.tsx`、`apps/web/src/routeTree.gen.ts`
