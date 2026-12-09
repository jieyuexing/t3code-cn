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
  - 宿主侧：AI 菜单「划词学英语」总开关（默认开）和「此网站不弹（域名）」，存本机 `localStorage` 的 `t3code-cn:browser-study:v1`；关掉时宿主直接告诉页面别发请求。haken 不在或版本过旧时总开关置灰并写「本机未装 haken」或「haken 版本过旧，请更新」（挂上标签、每次页面 dom-ready 时只要还不是「可用」就再问 `/status`，打开 AI 菜单时也问；防止启动时服务端还没拿到登录 shell 的 PATH 就被锁成未装）。
  - 服务端：内网（私有 IPv4、`100.64/10`、`localhost`、`.localhost`、`.local`、IPv6 环回与本地段）和公司站点直接回 `skipped`，不调 haken。公司站点只读 `~/.t3/userdata/cn-auto-tags.json` 里 `tag` 为 `ETECH` 的 `titlePatterns`（只读，复用 `makeAutoTagsLoader`），拿域名和页面标题去匹配。这些规则是标题关键词不是域名，`jira`、`eclipse` 一类泛词会误拦同名公开站，方向偏安全。
  - 对外发送只有 haken 自己的翻译与讲解，受 haken 的 `lookup` 外发开关和审计管；T3 不另发请求。
- **测试数据**：`apps/desktop/src/preview/study/fixtures/` 是 haken golden 样本的副本（内容不变，经仓库格式化换了缩进）；卡片与空状态测试、服务端解析测试都只用它们。

## 上游挂载点

| 文件                                                            | 改动                                                 | 增删     |
| --------------------------------------------------------------- | ---------------------------------------------------- | -------- |
| `packages/contracts/src/keybindings.ts`                         | `STATIC_KEYBINDING_COMMANDS` 加 `"browser.toggle"`   | +1       |
| `packages/shared/src/keybindings.ts`                            | 默认快捷键 `mod+alt+o`                               | +1       |
| `apps/web/src/components/settings/KeybindingsSettings.logic.ts` | 设置页标签 `Browser: Toggle Full View`               | +1       |
| `apps/web/src/components/ReopenClosedViewShortcut.tsx`          | 网页焦点内转发 `browser.toggle`                      | +1       |
| `apps/web/src/appInit.tsx`                                      | 导入并调用 `installBrowserModeCommands(router)`      | +2       |
| `apps/web/src/components/CommandPalette.tsx`                    | 导入、取 `useBrowserModePaletteItem()`、推入动作列表 | +3       |
| `apps/web/src/i18n/translations/*.json`（11 份）                | 加 `c44bd83f196544f5`，删旧 X 入口 4 键（见撤回）    | 各 +1/-4 |
| `apps/desktop/src/preview-pick-preload.ts`（划词）              | 导入 `study/StudyPreload.cn.ts`                      | +1       |
| `apps/desktop/src/preview/Manager.ts`（划词）                   | 按标签挂、卸发音监听 `attachStudyGuest`              | +4       |
| `apps/web/src/browser/HostedBrowserWebview.tsx`（划词）         | 监听 effect 里 `attachBrowserStudy` 与卸载           | +3       |
| `apps/desktop/vite.config.ts`（划词）                           | `domTests` 加小窗组件测试                            | +1/-1    |

## 撤回

- 整笔：`git revert <本提交>`（提交说明含「浏览器形态」）。
- 手工：删 `apps/web/src/browser/mode/` 与 `BrowserBookmarksMenu.cn.tsx`，`MoreMenu.cn.tsx` 去掉书签下拉，`BrowserQuoteMenu.cn.tsx` 与 `SidebarWebEntries.cn.tsx` 取本提交的父版本，上表 6 个上游文件删对应行，11 份词表删 `c44bd83f196544f5` 并按父版本补回 `e6d73b13caa228cc`、`40e1d0c07b5e858b`、`f169df7b731d5eed`、`1d2296f5d73eb6a7`。

- 划词学英语（分支 `cn/browser-study`）：删 `apps/desktop/src/preview/study/`、`apps/web/src/browser/study/`、`apps/server/src/http/browserStudyHttp.cn*.ts`，`cnRoutes.cn.ts` 去掉 `browserStudyRouteLayer`，`BrowserQuoteMenu.cn.tsx` 去掉两个开关，上表「划词」4 行删对应行。

## 同步上游时

上表文件冲突取上游再按表重接。`ChatView` 的最大化判定（`canMaximizeRightPanel`、`rightPanelState.maximized`）或 `rightPanelStore` 的 `setMaximized`/`openBrowser` 改了，浏览器形态会跟着变，先跑 `apps/web` 的 `vp test run --project browser src/browser` 与 `vp test run src/browser/mode`。划词学英语依赖浏览器标签 preload 入口（`preview-pick-preload.ts`）、`Manager.ts` 的按标签监听安装、`HostedBrowserWebview.tsx` 的 `ipc-message`；这三处改了先跑 `apps/desktop` 的 `vp test run src/preview/study src/preview/Manager.test.ts`。

## 未覆盖与局限

- **Electron 真机未验**：原生 `<webview>` 画在 HTML 之上，最大化正好改它的尺寸；入口、右键菜单、`mod+alt+o` 在网页焦点内的转发、AI 菜单真实提取，都只在 Chromium 浏览器测试（桩 `<webview>`、桩 `addBrowserSurface`）里跑过。
- **浏览器形态跟着会话走**：切到别的会话看到的是那个会话自己的面板状态，不会带着整页浏览器过去；标签也属于各自会话。
- 「回到开过浏览器的会话」只认本次运行里加载过浏览器状态的会话，重启后第一次在无会话页面点入口会落到新草稿。
- 窄窗口下没有整页，只有抽屉。
- 测试只断言了草稿 store（引文与追加的提示词），没挂真实输入框看渲染。
- 移动端（`apps/mobile`、`apps/mobile-nitro`）未做；网页端不显示入口。
- 选中文字后网页右键「问 AI／翻译／解释」没做：需在 `apps/desktop/src/window/DesktopWindow.ts` 的 context-menu 加项、新增主进程→渲染进程通道并带上标签身份、补桌面词表，改动面大。
- Agent 侧的「只读干净正文＋选区」工具没做：`preview_snapshot` 拿不到选区，`preview_evaluate` 不能在用户控制的标签里跑；补它要新 MCP 工具（模型可见文案须跑 evals）、`packages/contracts` 自动化协议、服务端与桌面两条执行路径。
- 划词学英语 **Electron 真机未验**：小窗只在 jsdom 组件测试里画过（golden 回包）；x.com 的严格 CSP、SPA 换页、顶层弹层压不压得住站点浮层、`say` 发音、从 Finder 启动的打包版能否找到 haken，都要真机看。
- 划词学英语的空状态里，`translation_timeout`、`translation_failed`、`history_write_failed`、`senses` 为空但有 `dictionary_excerpt` 这几行已实现但没有 golden 样本，测试没覆盖，待 haken 侧补样本。
- 发音只有 macOS；划词只看主框架，iframe 里的文字（如嵌入推文）不弹。
- 「发消息时自动带上当前页」不做，属待定项（与「当前在读不自动上报」旧决定冲突）。
