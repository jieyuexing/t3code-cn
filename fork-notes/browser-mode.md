# 浏览器形态（整页浏览器 + AI 入口）

用户 12-09「左下角的 X 面板改成浏览器面板 并且是占据主面板 相当于在 T3 里做一个浏览器形态 并且加入 AI 浏览器相关的接口与功能」，覆盖 12-06「左下角 X 只在当前会话右侧开标签」。用户方向见总仓 `host/docs/PRODUCT-DIRECTION.md`，本文只写现行结构。书签、引文、伴随侧栏分别见 [browser-bookmarks.md](browser-bookmarks.md)、[browser-quote.md](browser-quote.md)、[browser-companion.md](browser-companion.md)。

## 现行形态

- **做法**：不新建 `/browser` 路由，复用上游右侧面板的「最大化」。浏览器形态 = 当前会话的右侧面板打开、激活的是浏览器标签、且最大化（`isBrowserModeActive`）。标签、登录态、Agent 的 `preview_*` 都是同一个会话的浏览器（`preview_*` 按 `threadId` 路由），点面板头「还原」或再选一次入口就是左聊天、右网页并排。
- **入口**（逻辑都在 `apps/web/src/browser/mode/browserMode.cn.ts` 的 `toggleBrowserMode`）：
  - 桌面版右键右侧应用栏的「Browser」图标，选「Full browser view」；已在浏览器形态时显示「Exit full browser view」。左键仍是打开或切到浏览器标签。面板头的最大化／还原按钮不变。侧栏左下角不再放浏览器入口。
  - 命令面板「打开浏览器（整页）」（`browserModePalette.cn.tsx`）。
  - 快捷键 `mod+alt+o`（命令 `browser.toggle`，设置页显示「浏览器：切换整页」）。已有安装由服务端启动时补齐缺失的默认键（`apps/server/src/keybindings.ts` 的 backfill），用户已占用同一组合时跳过；连旧版服务端（如 141）时没有这个默认键。焦点在网页里时由桌面转发（加进 `PREVIEW_FORWARDED_COMMANDS`）；原有 `mod+alt+e`（面板最大化）同样能还原。
- **选哪个会话**：路由上有会话或新会话草稿就用它；在设置、用量弹层上用弹层下面那个会话；在 PR、问题、工作流页或首页没有会话时，回到上次进浏览器形态的会话，再退到「本次运行里开过浏览器标签、最近更新」的会话；都没有就在默认项目新建草稿。没有项目时提示先加项目。
- **打开顺序**：先 `openBrowser`（有激活标签）或 `addBrowserSurface`（新开空白标签，起跳页是书签），同步 `setMaximized(true)`，不走 `requestMaximize`（`ChatView` 在 effect 里异步消费，会先闪一下窄面板）。面板原本关着时先置最大化再开，开着时等新标签出现后再切，失败时把最大化撤回。
- **一次性**：上游的 `maximized` 按会话持久化，浏览器形态进过的会话会一直最大化。所以由入口、命令面板、`mod+alt+o` 进入时，把被最大化的面板宿主记进 `t3code-cn:browser-mode-host`（localStorage，跨重启）；路由切到别的会话（侧栏、命令面板、快捷键都算）就把它还原并清掉标记，用户自己还原后也清掉。手动点最大化不记标记，切会话时照上游维持原样。
- **禁用与降级**：整页形态只在桌面版提供（`isPreviewSupportedInRuntime()`）。会话属于远端环境且标签由它的无头浏览器推流时，右键菜单、命令面板和快捷键都只弹提示不执行。桌面版主环境的标签数据上是 `server`，但由本机原生绘制，整页照常可用。窄窗口下右侧面板是抽屉（`ChatRightPanel.tsx` 改用 Sheet），不能最大化，入口退化为打开抽屉。
- **右下角网页应用**：固定到应用栏的书签和 Jira 都在应用栏底部，各占一个浏览器标签，规则见 [browser-bookmarks.md](browser-bookmarks.md#应用栏网页应用)。手机端没有应用栏，不做这一项。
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
- **链路**：复用划词的四段。菜单经 `webview.send("cn-study:compose")` 让页面自己读选区或输入框，宿主不碰页面文字。请求为 `op: "compose"`，到服务端 `/api/cn/browser/study/compose`，再调 `haken study compose --json`（95 秒）。stdin 给 `text`、`source_url` 和可选的 `context`，`mode` 不传（haken 默认 `auto`）。
- **上文**：在 X 上回复或引用时，`context` 取那条帖子的正文（最多 1000 字符），浮窗底部注明「已参考所回帖子」；发新帖不带。靠 X 的 `data-testid`（`tweet`、`tweetText`）识别，X 改版后取不到就照旧只发 `text`。口吻由 haken 的提示词定，按 X 发帖写（用户 12-22：风格随和点，专门在 X 上发布用）。
- **浮窗**：列出各条说法（语气标签、中文说明）、改动点（删／增）、值得记的表达和生成方。
  - 「复制」是第一条的主按钮，走主进程 `clipboard`（`cn-study:copy`），不靠页面权限。
  - 「填入」先恢复原来的选区，或全选那个输入框，再 `document.execCommand("insertText")`，让页面编辑器当作一次普通输入。失败时复制并提示按 ⌘V，成功就关窗。从不改写 `contenteditable` 的 DOM，也从不发送。
  - 「存表达」调 `haken vocab add`，`--note` 为 `[expr] <出处>`：出处优先取包含该表达的改动说明，其次取包含它的那条说法的语气（haken 原值，如 `casual`；中文标签只用于显示），都没有就写模式（`polish` 或 `to_en`）。
  - 关窗只认 Esc、点外面和关闭按钮。生成要十几秒，滚动页面不关（划词小窗仍会因滚动关闭）。
- **隐私闸门**：与划词同一套。页面侧要划词学英语开着，宿主侧要站点没被屏蔽，服务端照样对内网和公司站点回 `skipped`。
- **撤回条件**（CONTRACT 第 7 节）：装机 14 天内调用少于 10 次，或存入的表达少于 5 条，就撤掉入口。

## 上游挂载点

| 文件                                                            | 改动                                                              | 增删  |
| --------------------------------------------------------------- | ----------------------------------------------------------------- | ----- |
| `packages/contracts/src/keybindings.ts`                         | `STATIC_KEYBINDING_COMMANDS` 加 `"browser.toggle"`                | +1    |
| `packages/shared/src/keybindings.ts`                            | 默认快捷键 `mod+alt+o`                                            | +1    |
| `apps/web/src/components/settings/KeybindingsSettings.logic.ts` | 设置页标签 `Browser: Toggle Full View`                            | +1    |
| `apps/web/src/components/ReopenClosedViewShortcut.tsx`          | 网页焦点内转发 `browser.toggle`                                   | +1    |
| `apps/web/src/appInit.tsx`                                      | 导入并调用 `installBrowserModeCommands(router)`                   | +2    |
| `apps/web/src/components/CommandPalette.tsx`                    | 导入、取 `useBrowserModePaletteItem()`、推入动作列表              | +3    |
| `apps/web/src/i18n/translations-cn/*.json`（fork 自有，11 份）  | 含 `c44bd83f196544f5`；上游 `translations/` 不改                  | 0     |
| `apps/desktop/src/preview-pick-preload.ts`（划词）              | 导入 `study/StudyPreload.cn.ts`                                   | +1    |
| `apps/desktop/src/preview/Manager.ts`（划词）                   | 按标签挂、卸发音监听 `attachStudyGuest`                           | +4    |
| `apps/web/src/browser/HostedBrowserWebview.tsx`（划词）         | 监听 effect 里 `attachBrowserStudy(webview, runtimeTabId)` 与卸载 | +3    |
| `apps/desktop/vite.config.ts`（划词）                           | `domTests` 加小窗组件测试                                         | +1/-1 |

## 撤回

- 整笔：`git revert <本提交>`（提交说明含「浏览器形态」）。
- 手工：删 `apps/web/src/browser/mode/` 与 `BrowserBookmarksMenu.cn.tsx`，`MoreMenu.cn.tsx` 去掉书签下拉，`BrowserQuoteMenu.cn.tsx` 取本提交的父版本，上表 6 个上游文件删对应行，11 份词表删 `c44bd83f196544f5` 并按父版本补回 `e6d73b13caa228cc`、`40e1d0c07b5e858b`、`f169df7b731d5eed`、`1d2296f5d73eb6a7`。

- 划词学英语（分支 `cn/browser-study`）：删 `apps/desktop/src/preview/study/`、`apps/web/src/browser/study/`、`apps/server/src/http/browserStudyHttp.cn*.ts`，`cnRoutes.cn.ts` 去掉 `browserStudyRouteLayer`，`BrowserQuoteMenu.cn.tsx` 去掉两个开关和「中转英／改地道」，上表「划词」4 行删对应行。只撤中转英：删 `openCompose` 及其后的浮窗代码、`composeView`、`/compose` 路由和菜单项。

## 同步上游时

上表文件冲突取上游再按表重接。`ChatView` 的最大化判定（`canMaximizeRightPanel`、`rightPanelState.maximized`）或 `rightPanelStore` 的 `setMaximized`/`openBrowser` 改了，浏览器形态会跟着变，先跑 `apps/web` 的 `vp test run --project browser src/browser` 与 `vp test run src/browser/mode`。划词学英语依赖浏览器标签 preload 入口（`preview-pick-preload.ts`）、`Manager.ts` 的按标签监听安装、`HostedBrowserWebview.tsx` 的 `ipc-message`；这三处改了先跑 `apps/desktop` 的 `vp test run src/preview/study src/preview/Manager.test.ts`。

## 未覆盖与局限

- **Electron 真机未验**：原生 `<webview>` 画在 HTML 之上，最大化正好改它的尺寸；入口、右键菜单、`mod+alt+o` 在网页焦点内的转发、AI 菜单真实提取，都只在 Chromium 浏览器测试（桩 `<webview>`、桩 `addBrowserSurface`）里跑过。
- **浏览器形态跟着会话走**：切到别的会话看到的是那个会话自己的面板状态，不会带着整页浏览器过去；标签也属于各自会话。
- 「回到开过浏览器的会话」只认本次运行里加载过浏览器状态的会话，重启后第一次在无会话页面点入口会落到新草稿。
- 窄窗口下没有整页，只有抽屉。
- 测试只断言了草稿 store（引文与追加的提示词），没挂真实输入框看渲染。
- 安卓端是底部第二格的浏览器面板，共用书签、引文、学英语与脚本库，见 [x-panel.md](x-panel.md)；`apps/mobile-nitro` 与 iOS 未做；网页端没有整页形态。
- 选中文字后网页右键「问 AI／翻译／解释」没做：需在 `apps/desktop/src/window/DesktopWindow.ts` 的 context-menu 加项、新增主进程→渲染进程通道并带上标签身份、补桌面词表，改动面大。
- Agent 侧的「只读干净正文＋选区」工具没做：`preview_snapshot` 拿不到选区，`preview_evaluate` 不能在用户控制的标签里跑；补它要新 MCP 工具（模型可见文案须跑 evals）、`packages/contracts` 自动化协议、服务端与桌面两条执行路径。
- 划词学英语 **Electron 真机未验**：小窗只在 jsdom 组件测试里画过（golden 回包）；x.com 的严格 CSP、SPA 换页、顶层弹层压不压得住站点浮层、`say` 发音、从 Finder 启动的打包版能否找到 haken，都要真机看。
- 发音只有 macOS；划词只看主框架，iframe 里的文字（如嵌入推文）不弹。
- 中转英 **Electron 真机未验**：`⌥E` 拦下后死键状态会不会残留、x.com 回帖框（富文本编辑器）对 `insertText` 的反应、`contenteditable` 读整段文字，都只在 jsdom 里用 `textarea` 测过（jsdom 没有 `isContentEditable`、`innerText`）。AI 菜单项没有浏览器测试。
- 「发消息时自动带上当前页」不做，属待定项（与「当前在读不自动上报」旧决定冲突）。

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

## 右侧浏览器固定到窗口

在桌面主窗口的浏览器工具栏点「⋮」左侧的图钉，再点一次取消。默认关闭。固定后，切换会话保留原浏览器的标签组、正在看的网页和可拖动宽度。取消后显示当前会话先前的面板和宽度。关闭最后一个网页、源会话失效或无权访问时自动取消。窗口宽度不超过 980 像素、右栏变成抽屉时暂停固定，拉宽后恢复。独立弹窗和手机端不提供此开关。

- `apps/web/src/browser/pin/` 存储源会话标识与固定栏宽度，分别使用 `t3code-cn:pinned-browser:v1` 和 `t3code-cn:pinned-browser-width`。重载窗口时恢复固定状态，网页本身仍按桌面版原有规则恢复。面板只显示源会话的浏览器标签，批量关闭也只处理这些标签。
- `ChatView` 复用源会话的网页实例和操作权限。切换会话不转移网页的自动化控制权。用户在当前聊天中主动引用、总结、添加截图或标注时，`BrowserComposerContext` 指定当前会话接收草稿。跨会话标注不直接发送。
- 用户另选文件、恢复其他面板或在当前聊天里打开新的浏览器链接时，让所选内容显示出来，必要时解除固定。浏览器工具栏本身的新标签仍在固定组里。
- 在 `apps/web` 运行 `vp test run src/browser/pin` 检查状态与组件。实测用独立数据目录的 Electron 44.10.1 开发版。A 打开两个本地网页并播放测试视频，B 打开另一网页。固定 A 后切到 B 再切回，核对网页实例、导航时间、滚动位置、视频时间、标签及宽度。再到 B 取消固定，核对原网页和宽度。已覆盖窗口重载、窄屏恢复和关闭最后一页。未在安装版或真实外站验收。
- 用户可随时取消固定。代码回退用 `git revert` 撤回引入本节的功能提交。旧版忽略这两个本机存储项，不必清理会话数据。

## Agent 浏览器的有头无头与前后台

用户 12-28「我希望在我们的内置浏览器中升级一套内部的 computer use 接口」「支持有头和无头 前台激活和后台非激活状态」。只管内置浏览器，不碰别的应用，也不接管用户的 Chrome/Edge。

### 现行做法

- **四种状态**：`preview_open` 加 `mode`（`headed` / `headless`）和 `display`（`foreground` / `background`），`preview_status` 返回当时的状态；确认不了 T3 窗口在不在屏幕上就报后台，`displayReason` 说明。两个都不传时与以前相同。
  - `headed` 是桌面版里的标签，带用户的登录；`headless` 是服务端自己的 Chromium。标签开出来就不能换，要换就新开一个。
  - 明确要 `headed` 而桌面没接上时报错，不会悄悄改成无头。远端环境和只跑服务端的环境没有桌面，一律报错。
  - 明确要 `headless` 又没给 `profileId` 时，用独立的浏览器上下文，不与别的标签共享 Cookie；给了就用那个配置，没有这个配置就报错。眼前的无头标签和要的配置对不上时，在打开网址之前就拒绝，原页不动，点名了 `tabId` 也一样；点名而没给 `profileId` 才接着用原来的配置。`profileId` 只决定新标签：不传 `mode` 点名复用时照旧约定保持原来的配置和登录，即使带了 `profileId`。要全新的无痕标签，传 `mode: "headless"` 和 `reuseExistingTab: false`，不带 `tabId` 和 `profileId`；少了 `reuseExistingTab: false` 会接着用手头的独立标签，里面可能已有登录。状态里的 `isolated` 说明是不是独立的，独立标签自己打开的子窗和它共用 Cookie。
  - `display` 随时可以切，页面不丢。前台只把标签显示到 T3 里，不会把 T3 窗口抢到别的应用前面；做不到时 `displayReason` 说明原因，带 `target` 打开时按导航结束后的实际情况算。T3 窗口最小化或隐藏时算后台。
  - 收到后台时，网页、桌面和两个手机端收起浮窗，面板里顺带登记的标签也撤掉。用户自己在面板里打开的不收。
- **后台弹窗不抢焦点**：
  - 对话框：只有 T3 窗口拿着焦点、标签显示着、Agent 又没在操作时，网页的 `alert` / `confirm` 才弹系统框，其余先扣着，Agent 从 `preview_status` 看到并回答。三样都满足时还没人答，补弹一次。窗口只是还原或重新显示、但用户还在别的程序里，不补弹。用户点了 Agent 正在操作的网页就算接手，扣着的框随即弹出。
    - Agent 应答对话框不等「模拟焦点」切换。Chromium 在网页自己的线程上回应这个切换，没答的对话框正占着这条线程，等它就是两边互等，`preview_dialog` 会等满 15 秒报超时。会撞上的有两种：回合结束、这个标签 5 到 10 秒没有操作后，T3 关掉模拟焦点；Agent 没操作过的网页自己弹框。别的命令照旧等焦点，所以对话框没答时其他操作仍会排队。
    - 在 T3 里连着弹两个框照常弹。焦点是按 `focus`、`blur` 事件记的，不只看 `isFocused()`：macOS 收起上一个框时键盘焦点可能还没回来，之后又不再有 `focus` 事件，只看 `isFocused()` 第二个框会一直不弹（依据 Electron 44.13.3 源码，没有真机实测）。
    - 标签刚接上时可能还找不到 T3 窗口，所以每次要用时再找，找到了就按它真实的焦点来。轮到用户时还是找不到，就等不到焦点，只能直接弹，免得网页一直停着；这种情况下用户在别的程序里也会弹。
    - 代价：用户在别的程序里时看不到网页有框在等，回到 T3 才弹。
  - 小窗：分不清是谁打开的，可能是用户的登录窗，所以一律直接出现，我们不藏也不关（12-29 实测关掉父标签后小窗还在）。只有 T3 窗口真的拿着焦点、标签显示着、Agent 又没在操作时才照常激活，其余都不激活。代价是 Agent 在后台打开的小窗也会出现在屏幕上，只是不抢焦点；用户在别的程序里等 T3 的登录窗时，要自己点一下它。
    - 小窗里的网页自己又弹 `alert` / `confirm` 时，同样先扣着，等这个小窗拿到焦点弹一次；T3 主窗口拿到焦点不算，用户正在用的小窗照常马上弹。代价是用户点小窗之前看不到它有框在等，那页也停着；Agent 看不见小窗，答不了这种框。
  - `prompt`：桌面标签里没有。Electron 把每个网页的 `prompt` 换成直接抛错（`prompt() is not supported.`），不是本功能改的；要用就开 `headless`。
- **桌面标签按键前先等页面画出一帧**：后台桌面标签刚打开新页面时，Chromium 会丢掉按键却照样回应。`preview_act` 的 `type` 和 `press` 先看页面的绘制记录，画过就直接发，之后再隐藏也认得出；没有记录就等两帧，最多约 1.3 秒，确定没画出来才报错并说明什么都没输入。无头标签不丢键，不等。
- **照图点击**：`preview_act` 的 `click` 和 `hover` 可传 `coordinateSpace: "screenshot"`，坐标就按这个 Agent 在这个标签最近一次看到的 `preview_snapshot` 图换算。只承诺换算准确。没有图、坐标在图外（右边界和下边界也算图外）、页面处于双指放大时拒绝并说明。截图以后换了页面或地址（含单页应用换路由）、滚动过、改了尺寸或像素比也拒绝，但这只是尽力检查，查不到的见「未覆盖与局限」。页面可能变过就重新截图，或改用 locator。带 `save` 的截图不算看到过。不传时坐标仍是 CSS 像素，1920 宽和手机宽度照图点仍会偏。
- **截图可疑时会说明**：写在 `preview_snapshot` 的 `screenshotNote` 里，页面文字照常返回。带 `save` 时丢了图就没有 `screenshotPath`，要看 `screenshotNote`。
  - 整张几乎同色（杂点不超过 16 个）算纯色，不黑的像素不到万分之五算近黑。两种都重画再截一次，按第二张判断。
  - 纯色而页面有内容：丢掉图。页面确实空白：注明。有画布、视频、图片或内嵌页：图照给，附警告。近黑：图照给，附警告。截不到帧：没有图，附说明。
  - 正常截图的格式和尺寸不变，每张多用的时间：1280x800 约 19 毫秒，1920x1080 约 26 毫秒，390x700 约 19 毫秒（改前改后交替各跑 3 轮、每轮 16 张，取各轮中位数再比；单轮之间能差 25 毫秒）。
  - 纯黑底、整页不到两行小字的页面会误报近黑，只是多一句警告：16 种深色页面 × 4 种尺寸共 64 张，误报 9 张：只有一个词 4 张，转圈 2 张，居中一句小字 2 张，终端两行 1 张。

### 为什么没有一次连续做多步

试过三轮（`preview_computer`，留在本地分支 `cn/browser-computer`，未合并），每轮独立复验都还有「说停了，页面却没停干净」的情况，用户事先定好再出现就不做了。卡住的都是 Playwright 和 Chromium 内部的状态，在外面拦输入看不到：

- 组合键按到一半停下，会留下一个没松开的修饰键（6 次里 6 次）。
- 网页自己的拖放停在 `dragstart` 时，会吞掉用户的下一次点击（8 次里 8 次）。
- 带滚动吸附的页面，报告停下之后还在滚（6 次里 6 次）。
- 停下之前发出的读取还没回来时，用户接管要等它。

要再做，先看上游 PR #53665（外部浏览器扩展）和 #54979（统一 Browser / Computer / Devices）有没有现成的，不要在外面再加一层拦截。

### 上游挂载点

| 文件                                                           | 改动                                                                                                     | 增删     |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------- |
| `packages/contracts/src/previewAutomation.ts`                  | `mode`、`display`、`isolated`、`displayReason`、`coordinateSpace`、`screenshotNote`                      | +52/-1   |
| `apps/server/src/preview/ServerBrowser.ts`                     | 打开时核对运行方式与配置、无头隔离、收到后台；说明为什么没到前台；桌面按键前等首帧；坐标换算；检查截图   | +109/-9  |
| `apps/server/src/preview/ServerBrowserPage.ts`                 | 导出测量与缩图，测量多返回文档、缩放和滚动位置；截不到帧时仍返回文字                                     | +24/-12  |
| `apps/server/src/preview/Manager.ts`                           | `open` 接受 `headless`；新增 `conceal`                                                                   | +32      |
| `apps/server/src/mcp/McpHttpServer.ts`                         | 有说明时允许没有图；存盘结果带说明                                                                       | +7/-1    |
| `apps/server/src/mcp/PreviewAutomationBroker.ts`               | `wantedDisplay`，把想要的前后台带到导航之后                                                              | +2       |
| `apps/server/src/mcp/toolkits/preview/handlers.ts`             | `display` 换算成 `open`；带上 `wantedDisplay`；别的动作带 `coordinateSpace` 时拒绝                       | +20/-15  |
| `apps/server/src/mcp/toolkits/preview/tools.ts`                | `save` 的说明：丢图时没有路径                                                                            | +2/-1    |
| `apps/desktop/src/preview/DesktopBrowserHost.ts`               | 按标签挂 `keepPopupsQuiet`，回合结束、重连、用户接手时补弹；回答 T3 窗口是否隐藏；应答对话框不等焦点切换 | +20/-2   |
| `apps/desktop/src/preview/Manager.ts`                          | 小窗选项并入 `quietPopupOptions`                                                                         | +5/-1    |
| `apps/web/src/components/preview/agentOpenedPreviews.ts`       | 收到后台时收起浮窗和它留下的面板标签                                                                     | +27      |
| `apps/mobile`、`apps/mobile-nitro` 的 `ThreadBrowserFloat.tsx` | 后台标签不显示浮窗                                                                                       | 各 +1/-1 |

逻辑在 `apps/server/src/preview/Preview{Modes,Still}.cn.ts` 和 `apps/desktop/src/preview/BackgroundPopups.cn.ts`。同名的上游测试文件里各加了对应用例。

### 撤回与同步上游

- **撤回**：功能、测试和文档分在 33 个提交里，只撤文档那个不会撤掉功能。连续的一段，从新到旧整段撤：`git revert <首个>^..<末个>`，首个是「后台标签的弹窗不抢焦点，轮到用户时再补弹」，末个是最后改本节的「文档：更新真机验证过的范围」。先后有依赖，不要从中间单挑，只有「网页停在对话框上时，Agent 的应答不再等焦点切换」可以单独撤，撤了会回到应答超时。只想退回「小窗自己的对话框照 Electron 原样弹、晚找到的 T3 窗口不管」，就撤「后来才找到 T3 窗口时也看真实焦点，登录小窗自己的对话框等小窗拿到焦点再弹」。想再退回「对话框不看焦点」，接着撤「用户在用别的程序时，网页的对话框不再弹出来，等 T3 拿到焦点再补弹」；要连小窗的焦点判断也退掉，再撤「用户在用别的程序时，网页弹出的小窗不再把 T3 拉到前台」，先后不能反。手工撤就删上面的 `.cn.ts` 和同名测试，挂载点各文件取首个提交的父版本，`agentContextBudget.cn.json` 改回那时的数。
- **同步上游**：冲突取上游再按表重接。`ServerBrowser.ts` 的 `setUpTab` 在连上桌面之后有两件事要同时保住：上游的 `deadline?.start()` 和 `answered`（桌面页面卡住 15 秒就放弃），本功能的 `tabModes.assertHeadlessAllowed`（要求有头就不降级）；两边各有测试，用例名含 `stuck desktop page`、`falling back to headless`。上游改了桌面弹窗（Electron 内部事件 `-run-dialog`）或升级 Electron 后，先在 `apps/desktop` 跑 `vp test run src/preview/BackgroundPopups.cn.test.ts`，再在真机上让后台标签弹一次 `alert`，看 T3 会不会跳到前台。
- **回归测试**：`apps/server` 跑 `vp test run src/preview src/mcp/McpHttpServer.test.ts src/mcp/toolkits/preview src/provider/AgentContextBudget.test.ts`，`apps/desktop` 跑 `vp test run src/preview`，`apps/web` 跑 `vp test run src/components/preview`。
- **小窗抢焦点的复现**（12-29 解锁实测出现过一次）：在 T3 里显示一个桌面标签，页面的按钮先 `alert`，答完 700 毫秒后 `window.open` 一个带尺寸的小窗。Agent 点按钮，别回答，结束回合，用户切到别的程序，再让对话框被答掉。修前 T3 会跳到前台；现在 T3 没有焦点时对话框不会再弹，所以要让 Agent 先答掉对话框，结束回合，再由网页开小窗。12-29 按这个顺序在真机上复测，小窗出现，前台没变。

### 未覆盖与局限

- 12-29 真机验证用的是隔离的开发版 Electron 窗口（macOS），不是安装版，安装后还要再看一遍。抢焦点、弹窗、点击、输入、前后台切换、最小化后安静还原都通过；只有换后端那一组没有通过，见下面「换了后端」。
- 对话框等 T3 拿到焦点才补弹，12-29 真机通过：没有焦点时隐藏或最小化再回来都不弹，拿到焦点弹一次。锁屏期间和解锁之后会不会补弹没有测。
- 应答对话框的超时，12-29 真机 3 条失败（隐藏或最小化后结束回合，下一回合再答），修后同样 3 条在真机上通过。这段等焦点的代码上游就有，`03e473428c5` 的主线一样，应当也会超时，没有在主线上实跑。
- 真的系统框会不会把 T3 带到前台没有测过：实测脚本用替身记录 T3 有没有去弹，不弹出真框。现在没有焦点就不会去弹，剩下的风险是弹出的瞬间用户刚好切走。
- 小窗自己的对话框等小窗拿到焦点再弹，规则有单元测试，依据是 Electron 44.13.3 源码（每个网页的 `alert` / `confirm` 都从自己的 `-run-dialog` 事件走，框挂在自己所在的窗口上）。真机上没有焦点的小窗弹框时，框没有出来，T3 也没到前台；点一下小窗会不会当场弹出没有测。
- 文件选择、HTTP 登录、网页权限这些系统窗口不归这套规则管。
- 换了后端（崩溃后自动重启也算），桌面标签的页面会丢，未填完的内容一起没了。12-29 实测到页面不见；当天再测时测试工具中途报错（`Object has been destroyed`），没有得到新结论。原因是读源码推断的：新后端的标签列表从空的开始（`serverEpoch` 也换新），只重连自己列表里有的标签，T3 网页照新列表卸载原来的网页，组件测试里模拟得出来。这几处代码和 `03e473428c5` 的主线一样，但没有在主线上实跑对照。没答的对话框随页面一起没了，不会再弹。要留住页面得改标签编号和认领方式，这里没做。
- 照图点击只比较截图前后和点击前这几次看到的页面，中间的变化可能查不到，仍会点在原位置并报成功。例如：鼠标移上去才引发的滚动；滚走又滚回来、地址改走又改回来；地址和整页滚动都没变的内容更新，包括页面里某个容器自己滚动。反过来，只改 `#` 后面的页面也会被拒绝，重新截图就行。
- 整页空白的桌面标签没有绘制记录，画过再隐藏仍会被当成没画过，按键报错。
- 旧画面识别不了：截图内容不是纯色、不是近黑，但其实没更新时，不会有提醒。
- 桌面标签里 `window.open` 带尺寸开出的小窗是独立系统窗口，工具操作不了。
- 桌面标签里点文件框后，`preview_status` 看不到文件选择器，要用 `upload` 加 locator。
- Windows 和 Linux 的桌面版、远端连接、手机端收起浮窗没有实测；模型实际怎么用这些参数没有跑 evals（要付费模型）。
