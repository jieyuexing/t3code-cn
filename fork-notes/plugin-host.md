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
- 线程笔记沿用 [Thread Notes 原型](https://github.com/jieyuexing/pluginradar/tree/63a354f/examples/thread-notes) 的数据键与待办语法。`packages/client-runtime/src/threadNotes.cn.ts` 只处理环境、线程标识和纯文本。Web 与桌面的 `apps/web/src/cn/threadNotes/` 管理标题按钮、本机存储和面板，聊天视图传入已存在的主线程。固定浏览器的关闭与悬浮逻辑仍归 `browser/pin/usePinnedBrowserHost.cn.ts`。
- 从已保存会话的标题栏打开笔记，写下 `- [ ] 待办`，在预览中勾选，切到另一会话再切回并重新打开。应只看到当前会话的笔记。刷新应保留勾选，编辑时按 Escape 关闭并返回按钮。笔记获得焦点时，切换线程等全局快捷键照常可用，Escape 只关笔记。草稿、嵌入和后台视图没有该入口。窄窗下笔记移到聊天下方。
- React Native 与 Nitro 从已有会话的标题菜单打开「线程笔记」。两端共用本机文件读写队列，按键串行，排队中的旧正文由最新一份替换，重开等待上次写入完成。正文分别保存在各应用文档目录下的 `thread-notes-v1-<摘要>.txt`，清空时保留空文件。Nitro 的行内代码与粗体显示为纯文本。
- 笔记以明文保存在客户端，按环境和线程隔离。Web 与桌面使用同源 localStorage，清空内容会删除对应键，跨配置文件和设备不自动同步。其他窗口写入后，已打开的面板立即换成新内容，真正同时编辑时最后写入生效。写入失败的正文留在当前页面内存里，收起重开仍可复制或重试，刷新或关闭窗口后丢失。内容不会写入项目、提交给模型或作为远端命令暴露。撤回界面改动不清理已有笔记。

## 上游挂载点

- 应用栏：`apps/web/src/components/ChatView.tsx`
- 详情卡 Plan：`apps/web/src/components/chat/{threadDetailsItems.ts,ThreadDetailsPanel.tsx,ThreadDetailsCard.tsx,TimelineWorkGroupRows.tsx}`
- 网页引文：`apps/web/src/lib/composerContextRecords.ts`、`apps/web/src/components/composerContextPresentation.tsx`、`apps/web/src/components/chat/UserMessageContextChips.tsx`、`packages/shared/{package.json,src/composerContextReferences.ts,src/composerContextReferences.test.ts}`
- 公司资料小盾牌：`apps/web/src/components/{ChatView.tsx,chat/ChatHeader.tsx,chat/ThreadSubagentsPanel.tsx,chat/ThreadRelationshipsControl.tsx,chat/ThreadLineageWorkflowRow.tsx,chat/WorkflowOpeningBlock.tsx,settings/ArchivedThreadsPanel.tsx,sidebar/SidebarThreadRow.tsx}`
- 提示词助手：`apps/web/src/components/chat/ChatComposer.tsx`
- 助手设置页：`apps/web/src/components/settings/{SettingsSidebarNav.tsx,settingsSearch.ts}`、`apps/web/src/routes/_chat.settings.assistant.tsx`、`apps/web/src/routeTree.gen.ts`
