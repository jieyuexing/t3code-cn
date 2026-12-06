# 手机端 X 面板

安卓底部第二格原来由「拉取请求」和「问题」共用，左上角标题是下拉菜单。fork 在下拉里加第三项「X」，选中后这一格显示嵌入的 x.com，底栏这一格的标签与图标随之变成 X。用户方向见总仓 `host/docs/PRODUCT-DIRECTION.md`，本文只写现行结构。

## 现行形态

- **默认项**：共用格三选一，正在看的那项占格，否则取上次在这一格选的。上次的记录存在 fork 自有偏好键 `xPanelSlotTab`，为空时取 X。上游键 `sharedSlotTab` 只在选 PR 或问题时写，旧版装过的手机往往已存了 `pullRequests`；若沿用它，升级后看到的仍是 PR。所以 X 另用一个键，升级后第一次一定先看到 X。之后在下拉里切到 PR 或问题会被记住，App 启动仍进「聊天」。占格项被用户在设置里隐藏时让给 X。
- **页面**：`XPanelScreen.cn.tsx` 是一页（不分栏），顶部 `AppBar` 的标题仍是 `SharedSlotTitle`，所以能从 X 切回 PR 或问题；溢出菜单有「刷新」「在浏览器打开」两项（沿用已有译文）。WebView 底部按安全区与键盘高度取大留白（`KeyboardProvider` 让窗口不随键盘缩小，否则登录框会被键盘挡住），浮动底栏不会盖住 x.com 自己的底部导航。首次点到这一格才挂载 WebView，之后与其他 tab 一样常驻。
- **登录态**：用 `react-native-webview` 默认的系统 WebView，cookie 与本地存储由系统 WebView 落盘。以下已在库源码核实（14.0.1）：`domStorageEnabled` 在安卓默认开（`RNCWebViewManagerImpl.kt` 建实例时设 true）；`thirdPartyCookiesEnabled` 默认 true，这里仍显式写上；cookie 只在 `onPageFinished` 时 `CookieManager.flush()`（`RNCWebViewClient.java`）。UA 用系统默认值（带 `wv`），没有改。
- **链接**：库对 `originWhitelist` 以外的地址会直接 `Linking.openURL`，`twitter://` 一类地址会因此拉起 X 客户端。所以白名单放成 `*`，由 `xPanelAllowsLoad` 自己判断：http(s)、about、data、blob 放行，其余（`twitter://`、`intent://` 等）拦下不开。安卓事件不带 `isTopFrame`，按域名外跳会把 iframe 里的验证码一类跳转也踢出去，所以页内导航不按域名分流。站外链接靠新窗口：X 的外链都是 `target=_blank`（`t.co`），走 `onOpenWindow`，再由 `xPanelNewWindowAction` 决定：x.com、twitter.com、twimg.com 及其子域在面板内打开，其余 http(s) 交给系统浏览器。不传 `onOpenWindow` 时库会把新窗口链接吞掉。
- **返回键**：根屏的 `useHardwareBack` 对 X 让出（条件里多 `tab !== "x"`），因为 `BackHandler` 后注册的先调用，而子组件的 effect 先于根屏注册，切回 X 时根屏会抢先。X 页自己处理：网页能后退就后退，退到头再回「聊天」（聊天被隐藏时不拦）。SPA 内跳转靠库的 `doUpdateVisitedHistory` 发出导航事件更新 `canGoBack`。
- **平台**：`xPanelAvailable.cn.android.ts` 为 true，`xPanelAvailable.cn.ts`（iOS 与单测）为 false。iOS 的排序、隐藏与下拉都与上游一致，X 只出现在类型里。

## 文件

fork 自有（`apps/mobile/src/features/xPanel/`）：`xPanelTab.cn.ts`（常量与类型，不 import，供上游导航文件引用而不成环）、`xPanelAvailable.cn{,.android}.ts`、`xPanelNavigation.cn.ts`（排序插入、三选一隐藏、选中时写哪些偏好、下拉隐藏项）、`xPanelLinks.cn.ts`（放行与新窗口分流）、`XPanelScreen.cn.tsx`，及两份 `.cn.test.ts`。原生图标 `modules/t3-native-controls/android/src/main/res/drawable/t3_x.xml`（Simple Icons 的 X 标志，CC0，缩到 0.8）。

## 上游接线

| 文件                                                               | 改动                                                                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `layout/workspace/navigation-tab-order.ts`                         | `UnlistedTab` 加 `XPanelTab`，`NAVIGATION_TAB_LABELS` 展开 X 标签，`isNavigationTab` 认 `"x"`（否则排序与隐藏解析会把 X 丢掉）；+4/-2                         |
| `layout/workspace/navigation-tabs.ts`                              | 图标表展开 X 图标，`useHiddenNavigationTabs` 改调 `effectiveHiddenTabs`；+4/-2                                                                                |
| `layout/workspace/workspace-tabs-state.ts`                         | `resolveWorkspaceTabOrder` 外包 `withXPanelTab`，`workspaceUsesColumns` 对 X 返回 false，初始状态多 `x`；+6/-4                                                |
| `layout/workspace/WorkspaceTabsContext.tsx`                        | 隐藏计算改调 `effectiveHiddenTabs`，选中时改存 `sharedSlotPreference(tab)`，滚动表多 `x`；+6/-12（fork-guard 提示超 15 行，主要是导入与原 5 行调用收成 1 行） |
| `layout/workspace/SharedSlotTitle.tsx`                             | 标题表展开 X，`tab` 类型含 X，隐藏项改由 `sharedSlotMenuHidden` 给，「另一项被隐藏就不出菜单」改成「可选项少于 2 个」；+10/-7（同上提示）                     |
| `layout/workspace/WorkspaceRootScreen.android.tsx`                 | 面板列表与 `renderPane` 加 X，根屏返回键对 X 让出；+7/-3                                                                                                      |
| `layout/workspace/WorkspaceRootScreen.tsx`、`WorkspaceToolbar.tsx` | iOS 路径的穷举补 X（不可达，只为类型）；+1/-1、+5/-1                                                                                                          |
| `persistence/mobile-preferences.ts`                                | 偏好类型与清洗多 `xPanelSlotTab`；+5                                                                                                                          |
| `T3WorkspaceNavigationModule.kt`                                   | `tabIconPainter` 多 `"x" -> R.drawable.t3_x`；+1                                                                                                              |
| `layout/workspace/workspace-tabs-state.test.ts`                    | mock 掉 `XPanelScreen.cn`（它引入 WebView，测试环境解析不了）；+1                                                                                             |

## 局限

- 登录、冷启动保持登录没有在真机或模拟器验证（本机没有 AVD，也不该用用户账号）。谷歌、苹果一键登录在嵌入 WebView 里大概率被拒（谷歌按 UA 里的 `wv` 拦），且它们走弹窗回传，这里外跳系统浏览器后结果回不来；用户名加密码是预期可用路径。若真机实测 x.com 拦登录或登录保不住，先按下文「撤回」把 X 从 main 藏起来并重出包，改 UA 等尝试只在分支上做，确认登录能稳定保持后再放回主干（用户 12-06「别急着改 UA 硬扛」）。
- cookie 只在整页加载完成时落盘，登录后立刻杀进程可能丢登录；真机请登录后多点一两个页面再冷启动。
- 安卓 cookie 全应用共用：设置里的法律文档页用 `incognito` WebView，打开它会 `removeAllCookies`（库源码 `RNCWebViewManagerImpl.kt` 的 `setIncognito`），X 随之掉登录。这一刀不动上游。
- 打开 PR 或问题的深链（`AdaptiveWorkspaceLayout.tsx` 发 `select`）会把 `xPanelSlotTab` 一并记成该项，之后第二格停在 PR 或问题，要在下拉里手动切回 X；上游 `sharedSlotTab` 同样如此。
- 隐藏的 X 面板常驻，正在播的视频切走后可能继续出声。
- 平板与折叠屏的分栏布局下 X 只在内容区显示，侧栏列为空；`apps/mobile-nitro` 与 iOS 没有接。
- 「选句发到英语线程」未做。

## 撤回

- **开关（首选）**：`xPanelAvailable.cn.android.ts` 改为 `false`，安卓即走上游排序、隐藏与下拉规则，X 不出现（单测「没有 X 面板的平台沿用上游规则」覆盖该分支），重出包即可。
- **整笔撤回**：`git revert dea5857203`，或按下面手工还原。

删 `apps/mobile/src/features/xPanel/` 与 `t3_x.xml`，把上表各文件改回上游版本（同步时冲突直接取上游）。用户手机上残留的 `xPanelSlotTab` 会被清洗函数丢掉，无需迁移。

## 同步上游时

上表文件冲突取上游再按表重接；类型报错的地方（`Record<NavigationTab, …>` 缺 `x`）就是要补的地方。合并后在 `apps/mobile` 跑 `vp test run src/features/xPanel src/features/layout/workspace src/persistence` 与 `vp run typecheck`。

## 电脑端入口

用户 12-06「在电脑端把 X 面板加进来 预想中应该是左下角那边」，选定只做入口：侧栏左下角工具排（设置、拉取请求、问题、用量同排）多一个 X 图标，点开后在当前会话的自带浏览器开一个 `https://x.com/home` 标签。不另嵌整页面板，不做 X 专用工具。用户又说「我其实一直想围绕这个自带的浏览器做很多功能」，所以入口按通用的「侧栏网页入口」来写，X 是第一项。

- **做法**：站点表 `SIDEBAR_WEB_ENTRIES` 在 `apps/web/src/components/sidebar/sidebarWebEntries.logic.cn.ts`，每项是应用栏网页应用的 `WebAppItem` 加一组主机名。打开走应用栏和插件 `browser.open` 共用的 `openBrowserTab`（`pluginHost/browserTab.ts`），不调 `openWebApp`：它会把标签记成网页应用，应用栏「浏览器」按钮就不再认这个标签（`rail.logic.ts` 的 `webAppOfTab`）。当前会话已有 x.com 或 twitter.com（含子域）的标签时直接切过去，优先当前标签；页面地址先看桌面实时地址，再看服务端快照。界面在 `SidebarWebEntries.cn.tsx`，上游只有 `SidebarChrome.tsx` 两行接线。
- **显示条件**：只在桌面版显示（`window.desktopBridge.preview` 存在）。网页端和手机端的自带浏览器都是服务端无头 Chrome 推流，按已定约束不拿它开 x.com，所以不显示。桌面版上有两种情况置灰，鼠标移上去显示原因：路由里既没有会话也没有新会话草稿（提示先打开一个会话；草稿与应用栏一样能开浏览器，所以算有会话）；当前会话属于远端环境且没开回环隧道，它的标签也是远端无头推流。判断与 `previewRuntimeFor` 一致：本机环境、没有服务端浏览器的环境、或桌面走隧道加载的环境，才算在本机打开。
- **登录态**：标签用浏览器默认 profile（设置里的默认 profile 不会是无痕）。桌面按「环境 + 标签的 profile」分 Electron 分区（`apps/desktop/src/ipc/methods/preview.ts` 的 `resolvePartitionScope`），默认 profile 是 `persist:t3code-preview-<环境哈希>`，自选的非无痕 profile 是带 `profile-` 的 `persist:` 分区，都落盘，按代码应能重启后保持登录（未实测）。同一环境同一 profile 的各会话共用登录；换环境或在设置里换默认 profile 后，新开的 X 标签看起来像掉了登录。
- **出入**：没有浏览器操作权限（`preview:operate`）时入口不置灰，点了才弹错；桌面本机环境正常都有这项权限。
- **没做**：设置里的「导航入口」开关没有加 X。`OPTIONAL_NAVIGATION_ENTRIES` 在 `packages/client-runtime`，手机端设置页也在用，加了手机会多出一个无效开关。命令面板和快捷键也没加：面板里的「打开用量」是全局跳页，X 要依赖当前会话，要加得改上游 `CommandPalette.tsx` 和 contracts 的快捷键命令表，等用得多了再说。手机端用自己的 X 面板，这次不动。
- **加第二个站点**：在 `SIDEBAR_WEB_ENTRIES` 里追加一项（`app` 填 id、标题、地址，`hosts` 填要识别的主机名）。图标在 `SidebarWebEntries.cn.tsx` 的 `ENTRY_ICONS` 里按 id 补；没补的暂时显示 X 标志，所以加站点时要一起补。文案已经把站点名当变量，不用新增词条。

### 局限

- 本机环境的标签由服务端交给桌面绘制。桌面在 `DESKTOP_ATTACH_TIMEOUT` 内没接上时，服务端会退回无头浏览器（`ServerBrowser.ts` 里的 `markHeadless`），这时 X 也会走无头。入口不为这种情况另做判断。
- 判断「已有 X 标签」只看当前会话的标签；别的会话里开着的 X 不会切过去。
- 没有在真实桌面版点过：入口位置、置灰提示、x.com 能否登录、重启后是否保持登录、已有标签时是否切过去，都要装包后实测。

### 撤回

整笔撤回：`git revert $(git log --format=%h -1 --grep "侧栏左下角加 X 入口")`。或者手工还原：删掉 `SidebarWebEntries.cn.tsx`、`sidebarWebEntries.logic.cn{,.test}.ts`，去掉 `SidebarChrome.tsx` 的两行，再删掉 11 份 `apps/web/src/i18n/translations/*.json` 末尾的 4 个键（`e6d73b13caa228cc`、`40e1d0c07b5e858b`、`f169df7b731d5eed`、`1d2296f5d73eb6a7`）。同步上游时 `SidebarChrome.tsx` 如有冲突，先取上游，再把这两行接回工具排末尾。
