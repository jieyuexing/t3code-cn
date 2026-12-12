# 浏览器形态（整页浏览器 + AI 入口）

用户 12-09「左下角的 X 面板改成浏览器面板 并且是占据主面板 相当于在 T3 里做一个浏览器形态 并且加入 AI 浏览器相关的接口与功能」，覆盖 12-06「左下角 X 只在当前会话右侧开标签」。用户方向见总仓 `host/docs/PRODUCT-DIRECTION.md`，本文只写现行结构。书签、引文、伴随侧栏分别见 [browser-bookmarks.md](browser-bookmarks.md)、[browser-quote.md](browser-quote.md)、[browser-companion.md](browser-companion.md)。

## 现行形态

- **做法**：不新建 `/browser` 路由，复用上游右侧面板的「最大化」。浏览器形态 = 当前会话的右侧面板打开、激活的是浏览器标签、且最大化（`isBrowserModeActive`）。标签、登录态、Agent 的 `preview_*` 都是同一个会话的浏览器（`preview_*` 按 `threadId` 路由），点面板头「还原」或再点入口就是左聊天、右网页并排。
- **入口**（逻辑都在 `apps/web/src/browser/mode/browserMode.cn.ts` 的 `toggleBrowserMode`）：
  - 侧栏左下角固定一个地球图标「浏览器」（`SidebarWebEntries.cn.tsx`，沿用原文件名与导出名，上游 `SidebarChrome.tsx` 不动）。浏览器形态下按钮高亮，再点一次还原并排。
  - 右键入口弹原生菜单，列出 `pinToSidebar` 的书签（默认含 X），点选后打开或切到该站点标签并进入浏览器形态。书签弹窗与起跳页里「固定到侧栏」的含义因此变成「出现在侧栏浏览器入口的右键菜单」。
  - 命令面板「打开浏览器（整页）」（`browserModePalette.cn.tsx`）。
  - 快捷键 `mod+alt+o`（命令 `browser.toggle`，设置页显示「浏览器：切换整页」）。已有安装由服务端启动时补齐缺失的默认键（`apps/server/src/keybindings.ts` 的 backfill），用户已占用同一组合时跳过；连旧版服务端（如 141）时没有这个默认键。焦点在网页里时由桌面转发（加进 `PREVIEW_FORWARDED_COMMANDS`）；原有 `mod+alt+e`（面板最大化）同样能还原。
- **选哪个会话**：路由上有会话或新会话草稿就用它；在设置、用量弹层上用弹层下面那个会话；在 PR、问题、工作流页或首页没有会话时，回到上次进浏览器形态的会话，再退到「本次运行里开过浏览器标签、最近更新」的会话；都没有就在默认项目新建草稿。没有项目时提示先加项目。
- **打开顺序**：先 `openBrowser`（有激活标签）或 `addBrowserSurface`（新开空白标签，起跳页是书签），同步 `setMaximized(true)`，不走 `requestMaximize`（`ChatView` 在 effect 里异步消费，会先闪一下窄面板）。面板原本关着时先置最大化再开，开着时等新标签出现后再切，失败时把最大化撤回。
- **一次性**：上游的 `maximized` 按会话持久化，浏览器形态进过的会话会一直最大化。所以由入口、命令面板、`mod+alt+o` 进入时，把被最大化的面板宿主记进 `t3code-cn:browser-mode-host`（localStorage，跨重启）；路由切到别的会话（侧栏、命令面板、快捷键都算）就把它还原并清掉标记，用户自己还原后也清掉。手动点最大化不记标记，切会话时照上游维持原样。
- **禁用与降级**：只在桌面版显示（`isPreviewSupportedInRuntime()`）。会话属于远端环境且标签由它的无头浏览器推流时入口置灰并提示；命令面板和快捷键在这些情况下弹提示不执行。窄窗口下右侧面板是抽屉（`ChatRightPanel.tsx` 改用 Sheet），不能最大化，入口退化为打开抽屉。
- **工具栏「AI」按钮**（原引用按钮升级，`BrowserQuoteMenu.cn.tsx`，挂在 `MoreMenu.cn.tsx`）：问 AI（引用写进当前会话输入框并还原并排、聚焦输入框）；总结此页、翻译成中文、解释选区、提炼要点与待办（引文后在输入框末尾追加预置提示词，原有文字保留；解释选区要求先划选，否则提示，不换成全文）；引用到当前会话；引用本会话全部标签（最多 5 个，激活标签在前）；发送到其他会话…。一律只写草稿，不自动发送。预置提示词在 `browserMode.logic.cn.ts` 的 `BROWSER_AI_PRESETS`。PR、问题、工作流页的共享面板没有输入框，只保留「发送到其他会话…」。
- **Agent 能看到什么**：浏览器形态里的标签就是会话自己的浏览器标签，`preview_status` 列得出，`preview_snapshot` 能读任何标签。`preview_act`／`preview_evaluate` 按工具描述只用于 Agent 自己的或无人占用、无人控制的标签。已核实的控制规则：服务端无头标签要观看者发 `takeControl` 才算人控（`ServerBrowser.ts` 约 4018 行、`SessionControl.ts` 的 `agent()` 拒绝 `humanControl`）；桌面绘制的标签在用户输入后 750ms 内标为 `human`（`apps/desktop/src/preview/Manager.ts` 的 `publishHumanController`），源码里只见它用于录屏光标与拾取，没找到据此拒绝 Agent 的分支。桌面标签上 act／evaluate 的归属判定没有逐行核实。
- **工具栏「新建网页标签」与「书签」**（`BrowserBookmarksMenu.cn.tsx`）：`+` 按钮单击即开空白网页标签（不用走面板 `+` 的总菜单）；书签下拉列出全部书签，点选切到已开的同站标签或新开。

## 划词学英语

用户 12-09「我还想在网页上学习英语 划线单词和句子时能弹出小窗口进行翻译与讲解与音标」。页内注入只为这个小窗放行。数据接口照 haken 侧约定（总仓 `.local/tmp/haken/1209-study-lookup/CONTRACT.md`，haken `study lookup`／`study explain`，schema v1）。

- **形态**：在内置浏览器网页里划选英文，选区旁弹小窗。单词和短语显示英／美音标（没有时灰字「暂无音标」）、英／美发音按钮、释义、翻译、「讲解」（点开才调模型）、「加入生词本」；句子显示翻译、朗读、讲解，句中每个单词可再点开查，「‹ 返回句子」回来。点小窗外、按 Esc、滚动页面就关。第 5 节空状态逐条在 `studyLogic.cn.ts` 的 `lookupView`／`explainView` 里。
- **链路**（四段，各段只做一件事）：
  1. 页内：`apps/desktop/src/preview/study/StudyPreload.cn.ts` 随浏览器标签的 preload 每次加载文档都重新挂上（整页跳转重跑 preload，SPA 换页在同一文档里，监听不丢）。只在可信的鼠标抬起或 Shift 键抬起、且选区自上次读取后变过时读选区（Esc、滚动关掉后不会因同一选区再弹）；只有主要是英文、不在输入框里的选区才发请求。小窗是 `popover="manual"` 的顶层元素，`attachShadow({mode:"closed"})` 加构造式样式表（绕开 x.com 这类站点的 `style-src`），节点全用 `textContent` 建，不用 `innerHTML`。
  2. 页面 → 宿主：`ipcRenderer.sendToHost("cn-study:request", {id, op, text, context})`，宿主 `<webview>` 的 `ipc-message` 收（`apps/web/src/browser/study/browserStudy.cn.ts` 的 `attachBrowserStudy`，挂在 `HostedBrowserWebview.tsx` 的监听 effect 里），用 `webview.send("cn-study:response", …)` 回。页面传来的只有选中文字和所在句子；网址和标题由宿主自己从 webview 取。
  3. 宿主 → 服务端：一律请求**本机环境**（`localEnvironmentIdAtom`：主环境，没有时取与本应用同一 T3 目录的服务）的 `/api/cn/browser/study/{status,lookup,explain,vocab}`，不跟会话所在环境走：haken 只装在本机，网页文字也不该发到远端（如 141）。
  4. 服务端 → haken：`apps/server/src/http/browserStudyHttp.cn.ts` 子进程调 `haken study lookup --json`（8 秒）、`haken study explain --json`（95 秒）、`haken vocab add --json`（5 秒），命令与超时集中在 `HAKEN_STUDY_COMMANDS`。可执行文件顺序：环境变量 `T3CODE_CN_HAKEN_BIN` → `~/.local/bin/haken` → PATH（服务端启动时用 `-ilc` 读登录 shell 的 PATH，桌面也会推送 shell 环境快照，但读取超时或失败时 PATH 不变，所以留这个兜底）。T3 侧四种状态：找不到可执行文件或起不来 `haken_missing`，没有 `study` 子命令的旧版 `haken_outdated`（`/status` 探测 `haken study --help`，调用时 stdout 为空且退出码 2 或 stderr 含 `unrecognized subcommand` 也算），超时 `haken_timeout`，输出不是 JSON 或 `schema_version` 不是 1 `haken_bad_output`。快查固定 `record: true`，`source_url` 给页面网址（haken 只存域名，敏感页它自己不存）。
- **发音**：页面 → 主进程 `ipcRenderer.send("cn-study:speak")`，主进程按标签挂监听（`StudySpeech.cn.ts`，挂在 `Manager.ts` 的 `installWebContentsListeners` 旁，只认该标签主框架），用 macOS `say -v Daniel`（英）／`Samantha`（美）朗读，文字放在 `--` 之后。不在页面里用 `speechSynthesis`：标签隐藏时 webview 被静音（`Manager.ts` 的 `setAudioMuted`）。开始新的朗读或小窗关闭时先结束上一段（页面关窗时发 `{stop: true}`）。其他系统没有 `say`，按钮点了没声音。
- **隐私闸门**：
  - 页面侧：只有主要是英文的选区才发请求（拉丁字母占字母 80% 以上、不超过 1000 字）。
  - 宿主侧：AI 菜单「划词学英语」总开关（默认开）和「此网站不弹（域名）」，存本机 `localStorage` 的 `t3code-cn:browser-study:v1`；关掉时宿主直接告诉页面别发请求。haken 不在或版本过旧时总开关置灰并写「本机未装 haken」或「haken 版本过旧，请更新」（挂上标签、每次页面 dom-ready 时只要还不是「可用」就再问 `/status`，打开 AI 菜单时也问；防止启动时服务端还没拿到登录 shell 的 PATH 就被锁成未装）。设置 › 浏览器 › Browsing 有同一个总开关和「不弹划词的网站」清单（可逐个移除），并只读列出 Violentmonkey、haken 与翻译脚本状态。
  - 服务端：内网（私有 IPv4、`100.64/10`、`localhost`、`.localhost`、`.local`、IPv6 环回与本地段）和公司站点直接回 `skipped`，不调 haken。公司站点只读 `~/.t3/userdata/cn-auto-tags.json` 里 `tag` 为 `ETECH` 的 `titlePatterns`（只读，复用 `makeAutoTagsLoader`），拿域名和页面标题去匹配。这些规则是标题关键词不是域名，`jira`、`eclipse` 一类泛词会误拦同名公开站，方向偏安全。
  - 对外发送只有 haken 自己的翻译与讲解，受 haken 的 `lookup` 外发开关和审计管；T3 不另发请求。
- **测试数据**：`apps/desktop/src/preview/study/fixtures/` 是 haken golden 样本的副本（内容不变，经仓库格式化换了缩进）；卡片与空状态测试、服务端解析测试都只用它们。

## 中转英与改地道

用户 12-09「再看看怎么和英语学习深度结合一下」「需要结合中转英和英转中」。接口照 CONTRACT.md 第 7 节（haken `study compose`）。

- **入口**：网页里按 `⌥E`，或 AI 菜单「中转英／改地道（⌥E）」。有选区用选区；没有选区读焦点输入框的整段文字（`input`/`textarea` 里的选区也算选区；`input` 只认 text、search、url、tel，email 等没有选区接口）。中文选区不会自动弹。`⌥E` 在 macOS 是重音死键，只在这一页划词学英语开着时才拦下。
- **链路**：复用划词的四段。菜单经 `webview.send("cn-study:compose")` 让页面自己读选区或输入框，宿主不碰页面文字。请求为 `op: "compose"`，到服务端 `/api/cn/browser/study/compose`，再调 `haken study compose --json`（95 秒）。stdin 只给 `text`、`source_url`，`mode` 不传（haken 默认 `auto`）。
- **浮窗**：列出各条说法（语气标签、中文说明）、改动点（删／增）、值得记的表达和生成方。
  - 「复制」是第一条的主按钮，走主进程 `clipboard`（`cn-study:copy`），不靠页面权限。
  - 「填入」先恢复原来的选区，或全选那个输入框，再 `document.execCommand("insertText")`，让页面编辑器当作一次普通输入。失败时复制并提示按 ⌘V，成功就关窗。从不改写 `contenteditable` 的 DOM，也从不发送。
  - 「存表达」调 `haken vocab add`，`--note` 为 `[expr] <出处>`：出处优先取包含该表达的改动说明，其次取包含它的那条说法的语气（haken 原值，如 `casual`；中文标签只用于显示），都没有就写模式（`polish` 或 `to_en`）。
  - 关窗只认 Esc、点外面和关闭按钮。生成要十几秒，滚动页面不关（划词小窗仍会因滚动关闭）。
- **隐私闸门**：与划词同一套。页面侧要划词学英语开着，宿主侧要站点没被屏蔽，服务端照样对内网和公司站点回 `skipped`。
- **撤回条件**（CONTRACT 第 7 节）：装机 14 天内调用少于 10 次，或存入的表达少于 5 条，就撤掉入口。

## 上游挂载点

| 文件                                                            | 改动                                                              | 增删     |
| --------------------------------------------------------------- | ----------------------------------------------------------------- | -------- |
| `packages/contracts/src/keybindings.ts`                         | `STATIC_KEYBINDING_COMMANDS` 加 `"browser.toggle"`                | +1       |
| `packages/shared/src/keybindings.ts`                            | 默认快捷键 `mod+alt+o`                                            | +1       |
| `apps/web/src/components/settings/KeybindingsSettings.logic.ts` | 设置页标签 `Browser: Toggle Full View`                            | +1       |
| `apps/web/src/components/ReopenClosedViewShortcut.tsx`          | 网页焦点内转发 `browser.toggle`                                   | +1       |
| `apps/web/src/appInit.tsx`                                      | 导入并调用 `installBrowserModeCommands(router)`                   | +2       |
| `apps/web/src/components/CommandPalette.tsx`                    | 导入、取 `useBrowserModePaletteItem()`、推入动作列表              | +3       |
| `apps/web/src/i18n/translations/*.json`（11 份）                | 加 `c44bd83f196544f5`，删旧 X 入口 4 键（见撤回）                 | 各 +1/-4 |
| `apps/desktop/src/preview-pick-preload.ts`（划词）              | 导入 `study/StudyPreload.cn.ts`                                   | +1       |
| `apps/desktop/src/preview/Manager.ts`（划词）                   | 按标签挂、卸发音监听 `attachStudyGuest`                           | +4       |
| `apps/web/src/browser/HostedBrowserWebview.tsx`（划词）         | 监听 effect 里 `attachBrowserStudy(webview, runtimeTabId)` 与卸载 | +3       |
| `apps/desktop/vite.config.ts`（划词）                           | `domTests` 加小窗组件测试                                         | +1/-1    |

## 撤回

- 整笔：`git revert <本提交>`（提交说明含「浏览器形态」）。
- 手工：删 `apps/web/src/browser/mode/` 与 `BrowserBookmarksMenu.cn.tsx`，`MoreMenu.cn.tsx` 去掉书签下拉，`BrowserQuoteMenu.cn.tsx` 与 `SidebarWebEntries.cn.tsx` 取本提交的父版本，上表 6 个上游文件删对应行，11 份词表删 `c44bd83f196544f5` 并按父版本补回 `e6d73b13caa228cc`、`40e1d0c07b5e858b`、`f169df7b731d5eed`、`1d2296f5d73eb6a7`。

- 划词学英语（分支 `cn/browser-study`）：删 `apps/desktop/src/preview/study/`、`apps/web/src/browser/study/`、`apps/server/src/http/browserStudyHttp.cn*.ts`，`cnRoutes.cn.ts` 去掉 `browserStudyRouteLayer`，`BrowserQuoteMenu.cn.tsx` 去掉两个开关和「中转英／改地道」，上表「划词」4 行删对应行。只撤中转英：删 `openCompose` 及其后的浮窗代码、`composeView`、`/compose` 路由和菜单项。

## 同步上游时

上表文件冲突取上游再按表重接。`ChatView` 的最大化判定（`canMaximizeRightPanel`、`rightPanelState.maximized`）或 `rightPanelStore` 的 `setMaximized`/`openBrowser` 改了，浏览器形态会跟着变，先跑 `apps/web` 的 `vp test run --project browser src/browser` 与 `vp test run src/browser/mode`。划词学英语依赖浏览器标签 preload 入口（`preview-pick-preload.ts`）、`Manager.ts` 的按标签监听安装、`HostedBrowserWebview.tsx` 的 `ipc-message`；这三处改了先跑 `apps/desktop` 的 `vp test run src/preview/study src/preview/Manager.test.ts`。

## 未覆盖与局限

- **Electron 真机未验**：原生 `<webview>` 画在 HTML 之上，最大化正好改它的尺寸；入口、右键菜单、`mod+alt+o` 在网页焦点内的转发、AI 菜单真实提取，都只在 Chromium 浏览器测试（桩 `<webview>`、桩 `addBrowserSurface`）里跑过。
- **浏览器形态跟着会话走**：切到别的会话看到的是那个会话自己的面板状态，不会带着整页浏览器过去；标签也属于各自会话。
- 「回到开过浏览器的会话」只认本次运行里加载过浏览器状态的会话，重启后第一次在无会话页面点入口会落到新草稿。
- 窄窗口下没有整页，只有抽屉。
- 测试只断言了草稿 store（引文与追加的提示词），没挂真实输入框看渲染。
- 安卓端是底部第二格的浏览器面板，共用书签、引文、学英语与脚本库，见 [x-panel.md](x-panel.md)；`apps/mobile-nitro` 与 iOS 未做；网页端不显示入口。
- 选中文字后网页右键「问 AI／翻译／解释」没做：需在 `apps/desktop/src/window/DesktopWindow.ts` 的 context-menu 加项、新增主进程→渲染进程通道并带上标签身份、补桌面词表，改动面大。
- Agent 侧的「只读干净正文＋选区」工具没做：`preview_snapshot` 拿不到选区，`preview_evaluate` 不能在用户控制的标签里跑；补它要新 MCP 工具（模型可见文案须跑 evals）、`packages/contracts` 自动化协议、服务端与桌面两条执行路径。
- 划词学英语 **Electron 真机未验**：小窗只在 jsdom 组件测试里画过（golden 回包）；x.com 的严格 CSP、SPA 换页、顶层弹层压不压得住站点浮层、`say` 发音、从 Finder 启动的打包版能否找到 haken，都要真机看。
- 发音只有 macOS；划词只看主框架，iframe 里的文字（如嵌入推文）不弹。
- 中转英 **Electron 真机未验**：`⌥E` 拦下后死键状态会不会残留、x.com 回帖框（富文本编辑器）对 `insertText` 的反应、`contenteditable` 读整段文字，都只在 jsdom 里用 `textarea` 测过（jsdom 没有 `isContentEditable`、`innerText`）。AI 菜单项没有浏览器测试。
- 「发消息时自动带上当前页」不做，属待定项（与「当前在读不自动上报」旧决定冲突）。

## 竖排标签栏

用户 12-12「我们的浏览器面板学一下」，参考 macOS 应用 Bow 的左侧竖排标签栏（截图与录屏在总仓 `.local/tmp/t3code-cn/1212-bow-browser/`）。只做竖排栏，分屏、外部 App 窗口、Spaces 不做。

### 现行形态

- **何时出现**：会话的右侧面板最大化、且面板里至少有一个浏览器标签时（进浏览器形态即满足；之后切到终端、Diff 等标签栏也不消失，照 Bow 混排），最大化面板的页面左侧多一条竖排栏，顶栏里的横排标签藏起来（`invisible`，仍挂着，所以 `mod+t` 的「添加面板」菜单照常能弹）。并排（非最大化）、窄窗口抽屉、PR／问题／工作流页的共享面板（没有 `threadRef`）都保持上游横排。判定集中在 `isBrowserVerticalTabsAvailable`（`browserVerticalTabs.logic.cn.ts`）。
- **栏内容**（`apps/web/src/browser/tabs/BrowserVerticalTabs.cn.tsx`）：
  - 顶部「新建网页标签」，走面板自己的 `onAddBrowser`，浏览器不可用时置灰；右边是收起按钮。
  - 固定区：`pinToSidebar` 书签的图标格。点选先用 `findBookmarkTab` 找同站同账号的已开标签，找到就走面板的 `onActivate`，没有就 `openBrowserTab` 新开。
  - 标签列表：本会话右侧面板的全部标签（所有 kind），标题、图标、账号胶囊复用 `RightPanelTabs` 里现成的 `surfaceTitle`、`SurfaceIcon`、`previewFaviconOf`（由挂载处算好以 `describeTab` 传入，避免 fork 文件反向引用成环）；当前标签高亮，悬停出关闭按钮，关闭走面板自己的 `onCloseSurface`。
  - 栏是页面左边占位的兄弟节点，不是浮层：桌面的原生 `<webview>` 画在 HTML 之上，浮层会被盖住。
- **折叠**：栏头的收起按钮把状态写进 `localStorage`（`t3code-cn:browser-vertical-tabs-collapsed:v1`），折叠后回到上游横排，顶栏最左出现「展开竖排标签栏」按钮（只在浏览器形态出现）。默认值是 `browserVerticalTabsStore.cn.ts` 里的 `DEFAULT_COLLAPSED`（现为展开）。
- **`mod+t`**：没有新绑。`packages/shared/src/keybindings.ts` 里 `mod+t` 已是 `rightPanel.new`（右侧面板打开且不在终端里），它弹「添加面板」菜单，菜单里选「浏览器」就是新建网页标签。竖排栏下横排的 `+` 触发器仍在，测试覆盖了这条。
- **文案**：fork 自有文件按现有做法写死中文并带 `no-untranslated-copy` 的 disable 注释，没进词表；上游文件没有新增文案。

### 上游挂载点

| 文件                                                | 改动                                                                                                                                                        | 增删                |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `apps/web/src/components/RightPanelTabs.tsx`        | 导入；`threadRef` 可选 prop；`useBrowserVerticalTabs`；`describeVerticalTab`；顶栏插展开按钮、横排标签 `invisible`；页面内容外包 `BrowserVerticalTabsFrame` | +52（另有缩进改动） |
| `apps/web/src/components/ChatView.tsx`              | 给 `ChatRightPanel` 传 `threadRef={activeThreadRef}`                                                                                                        | +1                  |
| `apps/web/src/browser/mode/browserMode.logic.cn.ts` | `isBrowserModeActive` 的参数放宽成结构类型（fork 自有文件）                                                                                                 | +5/-2               |

### 撤回

- 整笔：`git revert <本提交>`（提交说明含「竖排标签栏」）。
- 手工：删 `apps/web/src/browser/tabs/`；`RightPanelTabs.tsx` 去掉上表那些行并取消 `BrowserVerticalTabsFrame` 的包裹；`ChatView.tsx` 去掉 `threadRef`；`browserMode.logic.cn.ts` 取父版本。浏览器里残留的 `t3code-cn:browser-vertical-tabs-collapsed:v1` 键无害。

### 同步上游时

`RightPanelTabs.tsx` 冲突取上游再按上表接回。回归：`apps/web` 跑 `vp test run src/browser/tabs src/browser/mode`、`vp test run --project browser src/browser src/components/RightPanelTabs.browser.test.tsx`。

### 失败判据

装机两周内用户没在浏览器形态里用竖排栏（用户口头确认）：把 `DEFAULT_COLLAPSED` 改成折叠，并冻结扩展（不再加功能）。

### 未覆盖与局限

- **Electron 真机未验**：栏与原生 `<webview>` 并排时网页的尺寸与位置跟随、顶栏拖拽区、`mod+t` 在网页焦点里的转发，都只在 Chromium 浏览器测试里用桩页面内容跑过，没在打包后的 App 里点过，也没在真实客户端里人工看过布局。
- **点非浏览器标签栏会消失**：判定要求激活的是浏览器标签。在栏里点终端、文件、Diff 等标签，浏览器形态就不成立，栏随之换回横排。要常驻只需放宽 `isBrowserVerticalTabsAvailable`（例如改认「最大化且面板里有浏览器标签」），先等用户反馈再定。
- 栏里的标签是简化版：没有拖拽排序（上游拖拽是横向轴与横向排序策略，不能直接复用）、没有静音按钮、待处理小点、重命名与右键菜单；侧聊天标签标题在其线程标题加载前显示「Thread」，不像横排那样取线程标题。
- 栏宽固定 `w-52`，不可拖宽；标签很多时栏内纵向滚动。
- 固定区只有 `pinToSidebar` 书签，没有分组与文件夹。
- 没有安卓、iOS 与网页端的对应实现。

## 多账号与隐私

用户 12-09「简单加下隐私指纹相关的功能 以及网页登录后保存的的状态隔离 类似于每个网页可以登录多个用户 互相隔离」，追问「至少给个可选的轻量指纹隔离（比如按配置档隔离 UA/语言/时区）」。复用上游浏览器配置档（每档一个 Electron 分区），fork 只补体验和隐私开关。界面上把「配置档」叫「账号」。

### 现行形态

- **账号菜单**（`apps/web/src/browser/profiles/BrowserProfileMenu.cn.tsx`，替换 `PreviewView.tsx` 地址栏左侧的上游配置档 Badge）：
  - 非默认账号显示醒目的名称胶囊，无痕标签用警示色；默认账号只显示一个小人图标。
  - 菜单项：「用另一个账号打开此页」（在当前标签右边新开）；「换账号重开（替换此标签）」（新开后关掉原标签）。两个子菜单都列出其他账号和无痕。
  - 两个子菜单末尾都有「新建账号并打开」，名字取站点书签标题或主机名，例如「X 账号 2」（默认账号算 1 号）。
  - 实现不走 `addBrowserSurface({ duplicateFrom })`，因为它的源标签配置档会覆盖传入的配置档；直接调 `openPreviewSession` 后自己挪标签位置（`profileActions.cn.ts`）。
- **标签头**：`RightPanelTabs.tsx` 在浏览器标签标题后挂 `BrowserTabProfileBadge.cn.tsx`，非默认账号显示名称小胶囊。
- **书签按账号区分**：书签的 `profileId` 字段原来就有。
  - `findBookmarkTab` 只切到同一账号的已开标签；`findBookmarkForUrl` 带上账号后，每个账号各自有星标。
  - 在某账号的标签里点星标，存下的书签绑定这个账号。
  - 起跳页和书签下拉里，非默认账号的书签显示账号名（`BookmarkProfileTag.cn.tsx`），同一站点可以并列多个账号。
- **无痕**：上游内置的 `incognito` 档，同一环境下所有无痕标签共用一个内存分区，菜单和胶囊提示里写明。桌面端发现某个无痕分区的最后一个 webContents（标签或弹窗）销毁时，清空它的存储和缓存（`BrowserPrivacy.cn.ts` 的 `prepareGuest`）。
- **隐私档位**：按账号设置，存在客户端设置 `browserPrivacyCn`（契约 `packages/contracts/src/browserPrivacy.cn.ts`）。设置页「浏览」里的「账号隐私」行（`BrowserPrivacySetting.cn.tsx`）可以逐个账号切换档位。桌面主进程在 `getClientSettings`、`setClientSettings` 两个 IPC 里同步这份设置，web 端启动时读客户端设置即触发同步；首个 webview 加载前是否一定已同步，读代码推断成立，真机未验。
  - **标准**（默认）：
    - 每个请求加 `Sec-GPC: 1` 和 `DNT: 1`。这一步合并进 `BrowserSession.ts` 已有的 `onBeforeSendHeaders`，因为同一 session 只保留最后注册的那个监听，`sec-ch-ua` 注入照旧。
    - 每个预览 webContents 和弹窗设 `setWebRTCIPHandlingPolicy("default_public_interface_only")`。
  - **严格**（无痕默认用这一档）：
    - 在标准基础上拦第三方 Cookie：按 eTLD+1 判定是否同站（`tldts`，包含 `github.io` 这类私有后缀；IP 和 `localhost` 各算一个站），删掉请求里的 `Cookie` 头和响应里的 `Set-Cookie` 头。
    - 地址栏账号菜单里「在 某站 允许第三方 Cookie」可以按站点一键豁免：存的是主机名，桌面端按同站匹配。
- **指纹伪装（UA、语言、时区）一项都不做**：Electron 44.10.1 探针实测：
  - CDP 的 UA 和语言覆盖到不了 SharedWorker 和 Service Worker，语言连专用 Worker 都到不了；
  - 时区覆盖能到各类 Worker，但到不了跨站 iframe（独立进程）。验证码恰好跑在跨站 iframe 里，主页面报纽约、iframe 报上海，比不伪装更显眼；
  - 要补 iframe 就得在共享调试器上开 `Target.setAutoAttach`，和上游 `DesktopBrowserHost` 的 CDP 中继冲突（中继转发全部调试器事件，断开时会关掉 auto-attach）。
  - 做了等于制造页面内部的不一致，反而更容易被识别。证据和评估见总仓 `.local/tmp/t3code-cn/1209-browser-profiles/RECORD.md`。设置页「账号隐私」的说明里写明不伪装 UA、语言和时区。

### 上游挂载点

| 文件                                                        | 改动                                                                     | 增删   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ | ------ |
| `packages/contracts/src/index.ts`                           | 导出 `browserPrivacy.cn.ts`                                              | +1     |
| `packages/contracts/src/settings.ts`                        | `ClientSettingsSchema` 和 `ClientSettingsPatch` 加 `browserPrivacyCn`    | +4     |
| `apps/desktop/src/preview/BrowserSession.ts`                | 登记分区（挂 `onHeadersReceived`）；`onBeforeSendHeaders` 合并隐私请求头 | +12/-7 |
| `apps/desktop/src/preview/BrowserSession.test.ts`           | 桩补 `onHeadersReceived`；断言补 GPC/DNT                                 | +20/-8 |
| `apps/desktop/src/preview/Manager.ts`                       | 导入；弹窗与 `prepareWebview` 调隐私准备                                 | +5     |
| `apps/desktop/src/ipc/methods/clientSettings.ts`            | get/set 时同步隐私设置                                                   | +6/-1  |
| `apps/web/src/components/preview/PreviewView.tsx`           | 地址栏 Badge 换成账号菜单；起跳页传入当前账号                            | +8/-10 |
| `apps/web/src/components/RightPanelTabs.tsx`                | 浏览器标签挂账号胶囊                                                     | +8     |
| `apps/web/src/components/settings/IntegrationsSettings.tsx` | 「浏览」组插入「账号隐私」行                                             | +2     |

没动 desktop preload 和 `MoreMenu.cn.tsx`。

### 撤回与同步上游

- **撤回**：
  - 撤 `a5952e95f2` 和 `c1603b9daa` 两笔（合并时若已 squash 则撤那一笔）。只撤后一笔会把已删掉的时区伪装带回来。
  - 也可以手工撤：删掉 `apps/web/src/browser/profiles/`、`apps/desktop/src/preview/BrowserPrivacy.cn.*`、`packages/contracts/src/browserPrivacy.cn.ts`，上表各文件取父版本，书签相关 `.cn` 文件取父版本。
  - 已写进客户端设置的 `browserPrivacyCn` 键，在旧版本里会被忽略。
- **同步上游**：
  - 上游改 `BrowserSession.ts` 的 `onBeforeSendHeaders` 时，冲突一律取上游，再把 `BrowserPrivacy.requestHeaders(...)` 包回回调里。如果上游自己也挂了 `onHeadersReceived`，要合并成一个监听。
  - 上游改 `resolvePartitionScope` 的作用域编码时，`profileIdForScope` 要跟着改，`BrowserPrivacy.cn.test.ts` 第一条测试会报出来。
  - 回归测试：`apps/desktop` 跑 `vp test run src/preview/BrowserPrivacy.cn.test.ts src/preview/BrowserSession.test.ts`；`apps/web` 跑 `vp test run src/browser/profiles src/browser/bookmarks`。

### 未覆盖与局限

- **Electron 真机未验**：账号菜单、标签胶囊、无痕清空、Cookie 拦截，在打包后的 App 里都还没点过。单测只覆盖纯函数和桩；分区隔离、剥 Cookie 头、WebRTC 策略、各类 Worker 和跨站 iframe 的覆盖范围，是用一次性 Electron 44.10.1 探针实测的，不是 App 内实测。
- **下载和 Passkey 不随账号隔离**：下载走同一个 `will-download` 处理和下载目录；Touch ID Passkey 走 App 级钥匙串访问组。
- **第三方 Cookie 拦不到的地方**：
  - 第三方 iframe 里 JS 读写的 `document.cookie`；
  - Service Worker 发出、没有所属页面的请求（判不了顶层站点，一律放行）；
  - `ws://`、`wss://` 握手（过滤器只含 http 和 https）。
- **WebRTC 策略没有关闭开关**：两档都只暴露公网接口，局域网 WebRTC 调试页（P2P 直连、本机 TURN）可能连不上。
- **指纹本身不隔离**：Canvas、WebGL、字体、屏幕等指纹各账号相同；出口 IP 也相同，要换 IP 只能靠代理或 VPN。
- **服务端推流的标签**（远端环境的无头浏览器）不吃这些隐私设置，菜单里不显示档位和豁免项。
- **无痕清空的触发条件**：无痕 webview 卸载时就会触发，App 重载或标签崩溃恢复也算。按网站保存的位置、剪贴板、摄像头授权留在内存里，到 App 重启才清。
- **历史记录没有补 `profileId`**：上游历史按项目、按网址合并，带上账号要改记录合并规则、旧数据迁移、六个写入点和起跳页的打开路径，改动面大，没做。从历史点开不会切回原来的账号；无痕访问本来就不进历史。
- 移动端不做。
