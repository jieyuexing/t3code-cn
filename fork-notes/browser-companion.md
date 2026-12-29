# 浏览器伴随层

T3 内置浏览器可以按网址规则或手动打开侧栏。外壳根据 `CompanionTarget` 选择适配器。`plugin-view` 复用插件视图，`direct-feed` 用于[内置 Jira 列表](jira-panel.md)（在 Jira 应用自己的标签里直接作为页面内容，看票时才挪到侧栏），`site-lens` 仅预留类型。

## 现行形态

- **布局**：外壳量自己的宽度，阈值 820px。宽于阈值时网页与侧栏左右并排（侧栏默认 360px，可拖 4px 手柄调到 280–560，松手或失焦时落盘）。窄于阈值时绝不盖浮层——原生 `<webview>` 画在所有 HTML 之上，浮层会被它压住——而是二选一：`swap`（默认）侧栏占满，网页在下面保持原尺寸但不可见、不可聚焦，并把 `visible=false`、`covered=true` 交给预览视图：原生网页收起；串流网页暂停画面和输入，连接与控制权保留，所以从列表连续点票不用重新取得控制权。真正切走标签或会话时照常断开、释放控制权。登录态留在原处，顶栏「返回网页」收起侧栏（且窄屏 `swap` 下命中自动规则时不强抢全屏，仅亮起工具栏小圆点提示，由用户主动点击切入）；`split` 上下各半，`BrowserSurfaceSlot` 自动把 webview 缩到上半。两种在窄屏时可从侧栏顶栏切换。
- **规则**：`companionRules.cn.ts`。含 `*` 的模式按整条地址通配（写了 `http(s)://` 就匹配含协议的整条地址，否则匹配去掉协议的地址）；不含 `*` 的按「域名或路径前缀」，在 `/`、`?`、`#` 边界结束，所以 `example.com/tracker` 不匹配 `/trackers`。大小写不敏感，无效或空地址返回 `false`。通配匹配逐段 `indexOf`，不用正则，防回溯爆炸（单测有对照）。「记住此页」存不带 `*` 的 `origin + pathname`（去末尾斜杠），保证按路径边界匹配；多条规则同时命中时按 `urlPattern` 更长者优先。
- **状态**：`companionStore.cn.ts`。规则、宽度、窄屏模式经 `localStorage` 持久化（键 `t3code-cn:browser-companion:v1`，读回时丢弃不合格的规则）；每个标签（`线程键:tabId`）的开合、手动选的目标只在内存。是否打开不靠 effect：`resolveCompanionView` 由「标签状态 + 规则 + 当前地址」推出，命中 `autoOpen` 规则且用户没在该规则下手动开关过就算打开。`userToggledUrl` 存的是用户最后操作时所在规则的 `urlPattern`，同一规则下关掉后不会因换页再弹开，换到别的规则才会再自动开。删除当前规则前先把正开着的侧栏固定为用户的，避免删规则把侧栏一并关掉。
- **适配器**：`PluginViewCompanionAdapter.cn.tsx` 把 `plugin-view` 渲染成 `PluginViewFrame`，并把 `{url, title, tabId}` 作为 `PluginViewContext.browser` 传给页面。网址变化时走已有的 `pushContext`，iframe 不卸载不重建。插件宿主关闭、无权限、视图不存在或被隔离时显示提示加「打开插件设置」「更换面板」。面板不可见时与 `PluginViewPanel` 一样不挂载。只有这个文件与 `companionAdapters.cn.tsx` 认识插件宿主。
- **工作目录**：外壳用 `threadRef` 取线程 shell 的 `worktreePath`，没有再取项目根，与 `ChatView` 的 `activeWorkspaceRoot` 同一规则。
- **文案**：中文写死在 `.cn.tsx` 里，文件头已关掉 `no-untranslated-copy`；不改全局翻译表。

## 上游挂载点

前两处以换导入为主，没有 JSX 缩进改动；`covered` 需要在预览视图和串流画面里各接一次：

| 文件                                               | 改的是什么                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web/src/components/preview/PreviewPanel.tsx` | `import { PreviewView }` 改指 `~/browser/companion/CompanionPreviewView.cn`，它在原 `PreviewView` 外加外壳并用 `children(pageVisible, covered)` 传回 `visible` 与 `covered`                                                                                                                                                                                                                                        |
| `apps/web/src/components/preview/PreviewView.tsx`  | `import { PreviewMoreMenu, type PreviewMoreMenuActions }` 改指 `~/browser/companion/MoreMenu.cn`，它在更多菜单左侧多渲染一个伴随侧栏开关（位置同「`trailingActions` 左侧」）；外壳经 `CompanionPageContext` 告诉它线程与标签，没有外壳时不渲染开关。另有一处 `useImperativeHandle`，把串流标签的导航经 `StreamedPageContext` 交给页面里的 Jira 列表；可选 `covered` 只转给串流画面，原生页和快捷键仍只看 `visible` |
| `apps/web/src/browser/ServerBrowserSurface.tsx`    | 可选 `covered`：与窗口隐藏走同一条暂停路径，不断开连接。可选 `children`：起跳页画在控制栏下方，`PreviewView` 对串流标签经它传入                                                                                                                                                                                                                                                                                    |

任务书原设计是在 `RightPanelSurfaceContent.tsx` 加 `workspaceRoot`、在 `PreviewPanel.tsx` 用外壳包 `<PreviewView>`、在 `PreviewView.tsx` 的 `trailingActions` 里插一行。照那样做：包一层 JSX 会让整段 `<PreviewView … />` 重新缩进，`trailingActions` 现在是单个三元表达式，加兄弟也要包 fragment 重缩进约 25 行，合计远超 6 行，所以改成换导入。代价：开关随 `PreviewMoreMenu` 一起显示，所以只在 `moreMenuActions` 非空时（有桌面桥或服务端渲染）出现——没有网页层时本来也没有可并排的页面。

**撤回**：把上面两行导入改回 `./PreviewView`、`./PreviewMoreMenu`，去掉两处 `covered`，把起跳页从 `ServerBrowserSurface` 的 `children` 移回 `PreviewView` 末尾，删 `apps/web/src/browser/companion/`；`pluginHost/` 下三处向后兼容扩展（`bridge.ts` 的 `PluginBrowserContext` 与可选 `browser`、`viewContext.ts` 的第三参、`PluginViewFrame.tsx` 的可选 `browser`）不传时与原来一致，可留。

## 同步上游时

两行导入冲突时取上游版本再按上表改回；`PreviewView` 与 `PreviewMoreMenu` 的 props 变了，包装组件靠 `ComponentProps<typeof …>` 跟随，类型会报错的地方就是要跟的地方。合并后跑 `apps/web` 的 `vp test run --project browser src/browser/companion src/components/preview`。

## 未验证

只在网页端（Chromium 浏览器测试；外壳用例的预览视图用桩，整页用例用真实预览视图加假 WebSocket）验证了布局、规则、降级与上下文推送。没有在 Electron 桌面端真机上看过 `<webview>` 在并排、`swap`、`split` 下的实际缩放与登录态保留，也没有在 141 Windows 上走查。侧栏顶栏没有独立的规则管理弹层，已保存规则只能在面板下拉菜单里逐条取消记住。
