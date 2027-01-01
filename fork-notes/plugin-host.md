# 插件与内置定制模块

## 插件

设置 → 插件可以安装、启用、停用和卸载插件，全程不重启、不刷新。插件只能向线程的右侧面板加标签页。需要别的位置时，等第二个真实插件用到再加。

### 结构

| 位置                                                          | 内容                                                                                                                                                                                                                       |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/http/pluginsHttp.cn.ts`                      | `GET/POST /api/cn/plugins` 与 `GET /api/cn/plugins/bundle`。装了什么只看 `<stateDir>/cn-plugins.json`，代码在宿主专用的 `<stateDir>/cn-plugins/<id>/<sha256>/`。不读写 `<stateDir>/plugins/`，那里有应用栏旧的 `rail.json` |
| `apps/web/src/cn/plugins/pluginRuntime.cn.ts`                 | 每台机器一份列表，加载、释放与确认记录                                                                                                                                                                                     |
| `apps/web/src/cn/plugins/PluginsSettings.cn.tsx`              | 设置页                                                                                                                                                                                                                     |
| `apps/web/src/cn/plugins/{PluginLauncher,PluginPanel}.cn.tsx` | 新建菜单入口、面板外壳与错误边界                                                                                                                                                                                           |
| `scripts/pack-plugin-cn.mjs`                                  | 打包                                                                                                                                                                                                                       |

- 插件归安装它的机器，只出现在这台机器的线程里。启用名单存在机器上，确认记录存在每个客户端上。
- 确认按清单与代码的摘要记录。内容一变，旧版立即停下，等用户重新确认。别的程序改了机器上的文件，也不能让新代码悄悄在客户端运行。
- 插件不在沙箱里，权限与 T3 Code 相同，所以启用前必须确认。
- 代码用同步的内联 `<script>` 执行。桌面 CSP 允许内联，不允许 `eval` 和 `blob:`，不要为插件放宽它。
- 安装先写好新代码，再原子替换 `cn-plugins.json`。已写好的代码不再改动，所以任何一步中断都还是完整的旧版或新版。最后只清理这个插件自己的旧代码，不碰其他插件，清不掉就留到它下次安装。请求中途取消时，也等文件操作做完才放下一个操作进来。
- 列表和卸载不读代码目录。代码丢失或与登记的摘要不符就不提供，重装同一份即可修好，也能照常卸载。
- `cn-plugins.json` 损坏或同一插件登记了两次时一律报错，不改也不清理任何东西。修好它，或删掉它从头开始。删掉后，各插件的旧代码在它下次安装时清理。
- 启用和卸载都带上界面看到的摘要，与登记的不符就返回 409 并刷新。
- 代码目录里有链接就不写入，清理也不跟随链接。
- 卸载只删安装目录，不动插件在客户端保存的内容。
- 开着的插件标签会保存，标题在注册和界面语言变化时各读一次并存成字符串，读不到就显示面板 id。关掉的插件标签不进「重新打开」历史。两个上游存储版本号都不递增，没有插件的旧版会显示一个可关闭的空白标签，但在旧版里关掉它之后，「重新打开」会一直报错，更早关闭的标签也打不开。
- 面板属于 `ChatView` 传入的线程，不读主窗口路由，侧聊和弹出窗口里也是如此。
- 其他窗口或设备改了启用状态后，本窗口在重新获得焦点、重连或打开设置页时更新。
- 手机端没有插件。

### 写一个插件

源码目录放 `plugin.json` 和入口文件：

```json
{
  "id": "local.example",
  "apiVersion": 1,
  "name": "Example",
  "version": "0.1.0",
  "entries": { "web": "web.tsx" }
}
```

```tsx
export function activate(host) {
  host.panels.register([{ id: "main", title: "Example", component: Panel }]);
}
```

面板组件收到 `threadRef`（`environmentId`、`threadId`）、`surface` 和 `visible`。`host` 另有 `React`、`environmentId`、`manifest` 和 `onDispose`。可以直接 `import` React，打包后用宿主的那一份，其他依赖会打进产物。

```sh
node scripts/pack-plugin-cn.mjs <源码目录> <输出目录>
```

在设置 → 插件填输出目录的绝对路径来安装。更新就是用新的产物再装一次。第一个插件是 [线程笔记](https://github.com/jieyuexing/pluginradar/tree/main/examples/thread-notes)。它沿用 `thread-notes:v1:` 存储键，内置版在网页和桌面写过的笔记会直接出现。内置版在手机应用文档目录留下的 `thread-notes-v1-<摘要>.txt` 现版本不读取。

### 换到上游插件系统

清单和 `activate(host)` 沿用上游 [#40222](https://github.com/pingdotgg/t3code/pull/40222) 在 `892e3afb827` 的格式。它合入后：

1. 对照最终的清单、`host` 接口和插件目录。上游自己编译 TypeScript 入口，插件直接装源码目录，不再需要打包。
2. 删除上表的文件、`/api/cn/plugins` 路由和下文「插件」一行的挂载点。
3. 插件目录不同（上游用 `plugins/`），需要重新安装。右侧面板里保存的 `plugin` 标签若与上游格式不同，在 `rightPanelStore.ts` 的迁移里丢弃。
4. 用户在上游的设置页重新启用并确认一次。笔记存在客户端，不用迁移。

## 内置定制模块

2026-12 拆除的旧插件宿主（子进程、服务转发、视图沙箱 iframe、Agent `plugin_services`/`plugin_call` 工具、插件安装/同意/缓存管理）不再恢复。此前寄居在其目录下的非插件功能保留为内置模块：

| 模块             | 现行路径                                                                                             | 说明                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 浏览器工具函数   | `apps/web/src/browser/browserTab.ts`、`composerQuote.ts`（+ `packages/shared/src/composerQuote.ts`） | 线程内置浏览器开标签与网页引文（`quote:` 评论项及 `web-quote` Agent 投影）                                                                                                               |
| 公司资料小盾牌   | `apps/web/src/cn/companyShield/`                                                                     | 会话标题旁的只读盾牌与悬停卡说明，只按该会话自己持久保存的标记走 `carriesCompanyData`，不提供开关                                                                                        |
| 详情卡 Plan      | `apps/web/src/cn/threadPlan/`                                                                        | 详情卡顶部 `todo_list` 计划进度区与 `useThreadPlanProgress`                                                                                                                              |
| 提示词助手与设置 | `apps/web/src/cn/promptAssistant/`、`apps/web/src/cn/CnAssistantSettings.tsx`                        | 快捷选项条、Prompt Refiner、上下文顾问与会话推进小精灵（设置路由 `/settings/assistant`）                                                                                                 |
| 右侧应用栏       | `apps/web/src/cn/rail/`、`apps/server/src/http/cnRailHttp.cn.ts`                                     | 内置面板固定/排序/溢出弹层与开关；独立持久化到 `<stateDir>/cn-rail.json`（`GET/PUT /api/cn/rail`），首次缺失时只读回退旧 `<stateDir>/plugins/rail.json` 并过滤 `plugin`/`web`/`needsYou` |
| 浏览器伴随层壳   | `apps/web/src/browser/companion/`                                                                    | 保留布局壳与 `direct-feed` 预留，移除插件视图适配器对插件宿主的依赖                                                                                                                      |

## 同步上游时

先对照本轮上游实际提供的接口。内置模块随客户端和服务端构建，不依赖插件安装目录。[自定义前端](../docs/user/custom-frontends.md) 替换整套 Web 界面，使用内置功能无须切换前端。

- 侧栏分组、研究会话与组主菜单由 `apps/web/src/components/sidebar/threadMenuExtras.cn.ts` 组合。上游入口保留权限和可见性判断。更新菜单时同时检查行菜单和会话操作菜单，避免只留一个入口。回归可运行 `vp run scenarios --target web research-threads-stay-with-their-main-thread research-follows-changes-from-another-device research-drag-yields-to-other-drops`。
- 固定浏览器的关闭与悬浮逻辑归 `apps/web/src/browser/pin/usePinnedBrowserHost.cn.ts`，聊天视图只调用它。
- 右侧面板的标签类型、新建菜单或设置导航变了，就按「上游挂载点」的「插件」一行逐个核对，再跑 `vp test run apps/web/src/cn/plugins apps/server/src/http/pluginsHttp.cn.test.ts`。

## 上游挂载点

- 插件：`apps/web/src/{appInit.tsx,rightPanelStore.ts,closedViewStore.ts}`、`apps/web/src/components/{ChatView.tsx,RightPanelTabs.tsx,chat/RightPanelSurfaceContent.tsx,chat/composerFocusRedirect.ts}`、`apps/web/src/components/settings/{SettingsSidebarNav.tsx,settingsSearch.ts}`、`apps/web/src/routes/_chat.settings.plugins.tsx`、`apps/web/src/routeTree.gen.ts`
- 应用栏：`apps/web/src/components/ChatView.tsx`
- 详情卡 Plan：`apps/web/src/components/chat/{threadDetailsItems.ts,ThreadDetailsPanel.tsx,ThreadDetailsCard.tsx,TimelineWorkGroupRows.tsx}`
- 网页引文：`apps/web/src/lib/composerContextRecords.ts`、`apps/web/src/components/composerContextPresentation.tsx`、`apps/web/src/components/chat/UserMessageContextChips.tsx`、`packages/shared/{package.json,src/composerContextReferences.ts,src/composerContextReferences.test.ts}`
- 公司资料小盾牌：`apps/web/src/components/{ChatView.tsx,chat/ChatHeader.tsx,chat/ThreadSubagentsPanel.tsx,chat/ThreadRelationshipsControl.tsx,chat/ThreadLineageWorkflowRow.tsx,chat/WorkflowOpeningBlock.tsx,settings/ArchivedThreadsPanel.tsx,sidebar/SidebarThreadRow.tsx}`
- 提示词助手：`apps/web/src/components/chat/ChatComposer.tsx`
- 助手设置页：`apps/web/src/components/settings/{SettingsSidebarNav.tsx,settingsSearch.ts}`、`apps/web/src/routes/_chat.settings.assistant.tsx`、`apps/web/src/routeTree.gen.ts`
