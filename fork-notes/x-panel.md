# 手机端浏览器面板（原 X 面板）

安卓底部第二格原来由「拉取请求」和「问题」共用，左上角标题是下拉菜单。fork 在下拉里加第三项「浏览器」（内部 id 仍是 `x`），选中后这一格是一个通用浏览器，首开仍是 x.com，与电脑端浏览器形态共用书签、划词学英语与油猴脚本库。用户方向见总仓 `host/docs/PRODUCT-DIRECTION.md`（12-10 选定「浏览器 + 划词学英语 + 轻 GM 脚本垫片」），本文只写现行结构。

## 现行形态

- **默认项**：共用格三选一，正在看的那项占格，否则取上次在这一格选的。上次的记录存在 fork 自有偏好键 `xPanelSlotTab`，为空时取 X。上游键 `sharedSlotTab` 只在选 PR 或问题时写，旧版装过的手机往往已存了 `pullRequests`；若沿用它，升级后看到的仍是 PR。所以 X 另用一个键，升级后第一次一定先看到 X。之后在下拉里切到 PR 或问题会被记住，App 启动仍进「聊天」。占格项被用户在设置里隐藏时让给 X。
- **页面**：`XPanelScreen.cn.tsx` 是一页（不分栏），顶部 `AppBar` 的标题仍是 `SharedSlotTitle`，所以能从浏览器切回 PR 或问题；右上是星标收藏、AI 与「更多」（书签、油猴脚本、在系统浏览器打开）。安卓手机上各 tab 共用一条顶栏（上游 `WorkspaceAppBar`），它只有搜索、筛选两个固定槽，`AppBar` 的 `actions` 投不进去，所以这三个按钮由 X 自己画好、经 `trailing` 叠在栏尾（盖住两个空槽，多出的一格由标题区 `paddingRight` 让出）。X 里的弹层（标签、书签、AI、脚本、学英语）用的 `Sheet` 带 `sheet` 栏，不投进共用顶栏，各画各的头。标题下一行是工具栏：后退、前进、地址栏（`resolveAddressBarInput`，与电脑同一套补全，非网址走 DuckDuckGo 搜索）、刷新、标签数。这一格不显示「新建会话」悬浮按钮（上游 `useSuppressAndroidHomeFab`，只藏这一格的），WebView 底部按安全区与键盘高度取大留白（`KeyboardProvider` 让窗口不随键盘缩小，否则登录框会被键盘挡住）：普通底栏时网页直接贴到底栏上沿；浮动底栏时仍让出浮动底栏那一行，不会盖住 x.com 自己的底部导航。首次点到这一格才挂载 WebView，之后与其他 tab 一样常驻。
- **登录态**：用 `react-native-webview` 默认的系统 WebView，cookie 与本地存储由系统 WebView 落盘。以下已在库源码核实（14.0.1）：`domStorageEnabled` 在安卓默认开（`RNCWebViewManagerImpl.kt` 建实例时设 true）；`thirdPartyCookiesEnabled` 默认 true，这里仍显式写上；cookie 只在 `onPageFinished` 时 `CookieManager.flush()`（`RNCWebViewClient.java`）。UA 用系统默认值（带 `wv`），没有改。
- **标签**：最多 8 个，满了新页面在当前标签打开；状态存本机文件（见「本机存储」）。只挂一个 WebView（`key` 为标签 id），后台标签只记网址与标题，切换即重新加载，所以后台标签的滚动位置与表单内容不保留。页内导航只改标签记录，不改 WebView 的 `source`，否则每跳一次都会整页重载。
- **书签**：读写电脑上的 `/api/cn/browser/bookmarks`（与桌面同一份，见 [browser-bookmarks.md](browser-bookmarks.md)）。PUT 是整份替换，所以每次改前先 GET 最新一份再改；电脑回 `degraded` 时只读；连不上时显示上次缓存并禁止修改。
- **AI 引文**：问 AI 与四个预置指令（提示词照抄桌面），选区优先，没有选区取视口内最长的 `article/main` 正文，再不行只引链接；写成 `quote:` 网页引文进所选会话或新草稿的输入框，**不自动发送**（格式见 [browser-quote.md](browser-quote.md)）。
- **划词学英语**：注入的选区监听在选区停稳 350ms 后上报选中文字和所在段落，底部浮出「查词翻译」「中转英 / 改地道」「问 AI」。前两项调电脑的 `/api/cn/browser/study/*`（haken），连不上或 haken 不可用、公司站点与内网被拦时在卡片里说明，不挡浏览。卡片逻辑 `studyLogic.cn.ts` 是桌面 `apps/desktop/src/preview/study/studyLogic.cn.ts` 的副本，两边改时要同步；将来可收进 `packages/shared`。
- **油猴脚本**：脚本库源头是总仓 `host/userscripts/`，由其 `sync.mjs` 部署到电脑的 `~/.local/share/t3code-cn/browser-scripts/`；电脑经 `/api/cn/browser/userscripts`（列表与单文件，见 `apps/server/src/http/browserUserscriptsHttp.cn.ts`）下发，手机在连上电脑后自动同步一次（首次装上脚本时按新注入包重挂当前页），之后在「油猴脚本」里手动同步；按 sha256 增量缓存，离线照常注入。电脑端没有该接口（旧版 T3）时提示先更新电脑端。不超过 512 KiB 的默认开，kiss 这类桌面重型脚本默认关、可手动开。注入包在页内按 `@match/@exclude` 判断、只在顶层窗口跑、同页去重；源码直接拼进函数体，不用 eval（x.com 的 CSP 会拦）。GM 垫片支持取值/存值/监听、菜单命令、`GM_addStyle`、`GM_xmlhttpRequest` 及 `GM.*` 异步版。存值按脚本存本机文件并预带进下次注入，监听回调的 `remote` 恒为 false。页面发回的 GM 消息都要带注入随机串，`GM_xmlhttpRequest` 另外要求脚本声明了该权限且命中当前页，由 RN 代发，普通请求不带 App 凭据；kiss 读 `__T3_CN_BRIDGE_URL__` 得到哨兵地址，其 `/v1/translate` 由 RN 转发到电脑的 `/api/cn/browser/translate`（haken，桌面桥同一套校验与公司站点拦截），其他桥接口回 `unsupported_on_mobile`。脚本菜单命令列在「油猴脚本」里的「本页脚本命令」。
- **注入时机**：安卓的 `injectedJavaScriptBeforeContentLoaded` 在 `onPageStarted` 里用 `evaluateJavascript` 补跑，不一定赶在页面脚本前，所以同一份包也给 `injectedJavaScript`（加载完再注一次），靠 window 标记去重。文档开始时 `documentElement` 往往还是 null，`document-start` 脚本要等它出现再跑（真 Chromium 实测，x-native-translator 依赖它）。
- **链接**：库对 `originWhitelist` 以外的地址会直接 `Linking.openURL`，`twitter://` 一类地址会因此拉起 X 客户端。所以白名单放成 `*`，由 `xPanelAllowsLoad` 自己判断：http(s)、about、data、blob 放行，其余（`twitter://`、`intent://` 等）拦下不开。安卓事件不带 `isTopFrame`，按域名外跳会把 iframe 里的验证码一类跳转也踢出去，所以页内导航不按域名分流。新窗口（X 的外链都是 `target=_blank` 的 `t.co`）走 `onOpenWindow`，http(s) 一律在面板内开新标签，其余忽略；要交给系统浏览器用溢出菜单。不传 `onOpenWindow` 时库会把新窗口链接吞掉。
- **返回键**：根屏的 `useHardwareBack` 对 X 让出（条件里多 `tab !== "x"`），因为 `BackHandler` 后注册的先调用，而子组件的 effect 先于根屏注册，切回 X 时根屏会抢先。X 页自己处理：网页能后退就后退，退到头再回「聊天」（聊天被隐藏时不拦）。SPA 内跳转靠库的 `doUpdateVisitedHistory` 发出导航事件更新 `canGoBack`。
- **平台**：`xPanelAvailable.cn.android.ts` 为 true，`xPanelAvailable.cn.ts`（iOS 与单测）为 false。iOS 的排序、隐藏与下拉都与上游一致，X 只出现在类型里。

- **电脑**：书签、学英语、脚本库与翻译都取「第一个已启用且已连上的环境」（`useBrowserHubEnvironment`），认证与 `autoTagRules.cn.ts` 同一套设备票据加 401 重取。连着多台电脑时不能选。

## 本机存储

App 文档目录下的 `t3cn-browser/`（`expo-file-system` 同步读、原子写；mobile 包没有 AsyncStorage）：`tabs.json`、`bookmarks.json`（书签缓存）、`userscripts.json`（脚本列表与手动开关）、`userscript-<文件名>`（脚本源码）、`userscript-values.json`（GM 存值）。删目录即全部复位。

## 文件

fork 自有（`apps/mobile/src/features/xPanel/`）：

- 导航：`xPanelTab.cn.ts`（常量与类型，不 import，供上游导航文件引用而不成环）、`xPanelAvailable.cn{,.android}.ts`、`xPanelNavigation.cn.ts`（排序插入、三选一隐藏、选中时写哪些偏好、下拉隐藏项）。
- 浏览器：`XPanelScreen.cn.tsx`、`BrowserSheets.cn.tsx`（标签、书签、AI 三个面板）、`xPanelLinks.cn.ts`（放行、新窗口、地址补全）、`browserTabs.cn.ts`、`browserBookmarks.cn.ts`、`browserQuote.cn.ts`、`browserAi.cn.ts`（写进会话草稿）、`browserHub.cn.ts`（调电脑接口）、`browserStorage.cn.ts`、`pageScripts.cn.ts`（注入网页的字符串脚本与消息解析；Hermes 拿不到函数源码，所以写成字符串）。
- 学英语：`StudySheet.cn.tsx`、`studyLogic.cn.ts`。
- 油猴：`userscripts.cn.ts`（元数据、匹配、注入包与 GM 垫片）、`userscriptStore.cn.ts`（同步与缓存）、`userscriptXhr.cn.ts`（代发请求）、`ScriptsSheet.cn.tsx`。
- 各自的 `.cn.test.ts`；共用顶栏的投栏行为（`trailing`、弹层不抢栏）测在 `apps/mobile/src/components/ui/WorkspaceAppBar.cn.test.tsx`。

原生图标 `modules/t3-native-controls/android/src/main/res/drawable/t3_x.xml`：文件名沿用，内容是 Material「language」地球图标（Apache-2.0），所以上游 `T3WorkspaceNavigationModule.kt` 不用改。

电脑端 fork 路由：`apps/server/src/http/browserUserscriptsHttp.cn.ts`（脚本列表、单文件、翻译转发），经 `cnRoutes.cn.ts` 挂上。

## 上游接线

下表是全部接线。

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
| `components/ui/AppBar.android.tsx`                                 | 共用顶栏分支把 `trailing` 转给 `WorkspaceAppBar`；带 `sheet` 的栏不投共用顶栏（否则弹层标题顶掉 tab 标题，关掉后栏变空，首页标签弹层同样受影响）；+3/-1       |
| `components/ui/WorkspaceAppBar.android.tsx`                        | 新增 `trailing`，与筛选按钮放在同一个叠在栏尾的绝对定位行里；+5/-2                                                                                            |
| `apps/mobile/vite.config.ts`                                       | `reactTests` 登记 `WorkspaceAppBar.cn.test.tsx`（DOM 测试只能在这里选环境）；+1                                                                               |

## 局限

- 登录、冷启动保持登录没有在真机或模拟器验证（本机没有 AVD，也不该用用户账号）。谷歌、苹果一键登录在嵌入 WebView 里大概率被拒（谷歌按 UA 里的 `wv` 拦），且它们走弹窗回传，这里外跳系统浏览器后结果回不来；用户名加密码是预期可用路径。若真机实测 x.com 拦登录或登录保不住，先按下文「撤回」把 X 从 main 藏起来并重出包，改 UA 等尝试只在分支上做，确认登录能稳定保持后再放回主干（用户 12-06「别急着改 UA 硬扛」）。
- cookie 只在整页加载完成时落盘，登录后立刻杀进程可能丢登录；真机请登录后多点一两个页面再冷启动。
- 安卓 cookie 全应用共用：设置里的法律文档页用 `incognito` WebView，打开它会 `removeAllCookies`（库源码 `RNCWebViewManagerImpl.kt` 的 `setIncognito`），X 随之掉登录。这一刀不动上游。
- 打开 PR 或问题的深链（`AdaptiveWorkspaceLayout.tsx` 发 `select`）会把 `xPanelSlotTab` 一并记成该项，之后第二格停在 PR 或问题，要在下拉里手动切回 X；上游 `sharedSlotTab` 同样如此。
- 隐藏的浏览器面板常驻，正在播的视频切走后可能继续出声。
- 不做多账号 cookie 分区：安卓系统 WebView 全应用只有一个 cookie 库。
- 后台标签不保活（见「标签」）；改了脚本开关或存值要刷新页面才进下一次注入。
- 油猴垫片是子集：没有 `GM_download`、`GM_notification`、`GM_openInTab`、`GM_getResourceText`、`@require`/`@resource`，也不认 `@include`（服务端只下发 `@match`）。`unsafeWindow` 就是页面 `window`。
- kiss 在手机上只验证到「无报错加载、规则请求走代发」，真页面翻译要真机点。
- 注入随机串不是硬边界：安卓的文档开始注入可能晚于页面自己的脚本，恶意页面理论上能抢先拦到 `postMessage` 拿走它，进而伪造 GM 存值或替命中脚本发请求。
- 只在真 Chromium（无头、严格 CSP 桩页）与单测里验证过：注入包与 GM 垫片、x-native-translator 的菜单与存值、划词与引文脚本。真 WebView 的注入时机、x-native 在已登录 x.com 上的真实翻译都没在真机走过。
- 只过了类型检查、从未实际执行过：手机调电脑的书签读写、AI 引文写进会话草稿、学英语卡片请求、脚本库同步与翻译代发。电脑端接口本身已用真服务端 curl 验证。
- 平板与折叠屏的分栏布局下 X 只在内容区显示，侧栏列为空；`apps/mobile-nitro` 与 iOS 没有接。
- 共用顶栏的三个按钮是叠在 Compose 栏上的 React Native 视图（与上游筛选按钮同一做法），只在单测里验证过渲染与不被弹层顶掉；真机上的位置、点按与「更多」菜单锚点要装机看。
- 浮动底栏模式下「新建会话」也由同一个 FAB 层画在浮动底栏旁，同样会藏掉；藏掉后那一块是否显得空、网页底部是否正好让出浮动底栏，都要装机看。

## 撤回

- **开关（首选）**：`xPanelAvailable.cn.android.ts` 改为 `false`，安卓即走上游排序、隐藏与下拉规则，X 不出现（单测「没有 X 面板的平台沿用上游规则」覆盖该分支），重出包即可。
- **只撤浏览器升级**：按倒序 revert 本轮四笔：`feat(mobile): 浏览器面板加油猴脚本库…`、`feat(mobile): 浏览器面板加划词学英语…`、`feat(mobile): 安卓 X 面板升级为通用浏览器…`、`feat(server): 新增托管油猴脚本下发与网页翻译转发接口`，回到纯 X 面板（图标随浏览器那笔一起还原）。服务端那笔可单独保留，不影响桌面。
- **只撤顶栏按钮与藏 FAB**：revert 提交 `fix(mobile): 安卓浏览器面板顶栏补回星标、AI 与更多…`，回到按钮不出、弹层顶掉标题、「新建会话」盖网页的旧状。
- **整笔撤回**：再 `git revert dea5857203`，或按下面手工还原。

删 `apps/mobile/src/features/xPanel/` 与 `t3_x.xml`，把上表各文件改回上游版本（同步时冲突直接取上游）。用户手机上残留的 `xPanelSlotTab` 会被清洗函数丢掉，无需迁移。

## 同步上游时

上表文件冲突取上游再按表重接；类型报错的地方（`Record<NavigationTab, …>` 缺 `x`）就是要补的地方。合并后在 `apps/mobile` 跑 `vp test run src/features/xPanel src/features/layout/workspace src/persistence` 与 `vp run typecheck`。

## 电脑端对应

侧栏左下角固定的「浏览器」入口，打开后浏览器占主区（浏览器形态），详见 [browser-mode.md](browser-mode.md)。书签见 [browser-bookmarks.md](browser-bookmarks.md)，引文见 [browser-quote.md](browser-quote.md)，脚本与翻译桥见 [browser-extensions.cn.md](browser-extensions.cn.md)。
