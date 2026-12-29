# 通用内置浏览器跨线程网页引文投递

作为内置浏览器收拢底座的第二刀，把「网页 → 会话」的跨线程引文闭环打通：用户在内置浏览器里浏览任意网页（X、文档、GitHub、文章、公司内网页面）时，可一键把当前选区、当前 X 帖子或当前网页正文做成标准 `quote:` 网页引文，投递到当前会话、任意已有会话或新建草稿会话的输入框中，绝不自动发送。相关书签与伴随侧栏说明见 [browser-bookmarks.md](browser-bookmarks.md) 与 [browser-companion.md](browser-companion.md)。

## 现行形态

- **可插拔提取器注册表（`apps/web/src/browser/quote/extractors/`）**：借鉴 Defuddle 分层，全部采用无外部依赖、不修改页面 DOM 的只读纯前端逻辑，可通过 `SITE_EXTRACTORS` 与 `createExtractorRegistry` 扩展更多站点（后续接 GitHub / Jira / 文档站只需新增一个 `PageExtractor` 模块并注册进数组）：
  1. **选区优先**：只要页面存在非空选区（`window.getSelection().toString().trim()`），直接返回 `kind: "selection"`（保留原文 + 页面标题 + URL + 来源标签「网页选区」）。
  2. **X 帖子提取器**（`xPostExtractor.cn.ts`）匹配 `x.com`、`twitter.com` 及其子域。手机和桌面共用 [帖子规则](../packages/shared/src/xPostQuote.cn.ts)，修改后用 `vp run --filter @t3tools/shared generate:x-post-quote` 更新注入脚本。提取规则如下：
     - **两套界面**。旧版靠 `data-testid` 识别。2026-11 的新版没有 `data-testid` 和 `time`，靠 `article`、`ul > li`、带 `lang` 的正文块和 `data-slot="embedded-tweet-frame"` 识别，依据是 Defuddle 收录的公开页面快照。识别思路借鉴 [Defuddle](https://github.com/kepano/defuddle)（MIT）的 `twitter.ts` 与 `x-article.ts`。脱敏夹具在 `apps/web/src/browser/quote/fixtures/`。
     - **主帖与账号**。详情页（含图片页）只认自身状态链接里的 ID 与地址一致的帖子。账号和链接也只取自这条链接，昵称仅用于显示。链接是 `/i/status/` 时，主帖改用地址里的账号，其他帖保留原样。没有 `time` 时，时间由帖子 ID 换算。
     - **上下文**。只收与主帖同一列表的帖子，分为上级帖、作者续帖和已加载评论，各带链接。遇到推荐区标题就停，广告、隐藏内容和取不到位置的单元格不收。认不出列表时只引主帖，并写明未取到上下文。
     - **主帖不在页面上**。只给主帖链接，并提示回到主帖再引用。
     - **正文**。外链还原成完整地址，图片给出地址，引用帖单列作者、链接和正文。机翻标为「X 页面机翻」，长帖未展开时提示「正文可能不全」。
     - **长度**。全文最多 8000 字，依次裁评论、作者续帖、上级帖、引用帖，最后才动主帖，并写明省略条数。
     - **时间线**。取视口内最靠上的可识别帖子，不带相邻帖。
  3. **通用正文提取器（`genericArticleExtractor.cn.ts`）** 优先定位并克隆正文容器，再剔除导航、弹窗和侧栏等噪音。输出保留标题、列表、围栏代码和链接。表格转为 GFM Markdown，保留空单元格，无表头时加空表头，合并单元格展开为空占位。每页最多展开 4,096 个单元格，补空列、表头及分隔行的额外开销限制在 4,000 字符内，超过剩余预算的表格按原行保留内容。正文图片保留替代文本、原有链接和图注，相对地址按页面基准 URL 解析，仅接受 HTTP(S)，过滤明显装饰图与跟踪像素。正文仍按 8000 字符限长（`PAGE_QUOTE_MAX_TEXT_CHARS`），超长时标注「正文已截断」。
- **桌面 `<webview>` 读取与降级桥（`readPreviewPageQuote.cn.ts`）**：经 `buildPageQuoteScript()` 将选区检查、`SITE_EXTRACTORS` 与 `genericArticleExtractor` 序列化为自包含 IIFE，查找 `webview[data-preview-tab="<runtimeTabId>"]`（回退 `webview[data-preview-server-tab="<tabId>"]`）并在 3000ms 超时保护下调用 `executeJavaScript(..., false)` 只读求值；若在服务端无头浏览器标签、无 `<webview>`、超时或脚本异常时，优雅降级为 `{ kind: "fallback", title, url, text: url, source: "仅网页链接（未能读取正文）", fallback: true }`。
- **跨线程标准 `quote:` 投递（`quoteDelivery.cn.ts`）**：所有投递均调用 `apps/web/src/browser/composerQuote.ts` 的 `addQuoteToComposer`（底层生成 `sectionId: "quote:<id>"` 的 `ReviewCommentContext` 写入 `useComposerDraftStore`，并立刻读回核验是否写入成功），只写草稿，绝不自动发送。
- **引文卡片展示（Web 草稿/已发送 + Mobile）**：`packages/shared/src/composerQuote.ts` 的 `webQuoteDisplay()` 统一解析标题、可点击 `http(s)` 网址与来源标签；Web 端 `UserMessageReviewCommentCard.tsx` 与 `ComposerReviewCommentDetails` 共用 `apps/web/src/components/WebQuoteCard.cn.tsx`（不拼工作区路径、不走 `ReadOnlySourcePreview`、不加 `text` 代码块围栏），Mobile 端 `ReviewCommentCard.tsx` 分支到 `apps/mobile/src/features/review/WebQuoteCard.cn.tsx` 同步渲染并支持点开外链。
- **工具栏入口与目标会话弹窗（`BrowserQuoteMenu.cn.tsx` + `QuoteTargetDialog.cn.tsx`）**：
  - 入口已升级为带文字的「AI」按钮（菜单项与预置提示词见 [browser-mode.md](browser-mode.md)），挂在 fork 自有 `apps/web/src/browser/companion/MoreMenu.cn.tsx` 中（上游 `PreviewView.tsx`、`PreviewChromeRow.tsx` 零改动）；仅在有效 `http(s)://` URL 时可点击。
  - 「引用到当前会话」一键提取并写入当前线程草稿，弹轻提示标明来源类型。
  - 「发送到其他会话…」先提取内容并打开弹窗：顶部展示来源标签、提示徽标、标题、URL 与正文前 3 行预览；支持按标题/项目名实时过滤；支持「+ 新建会话」（沿用 `useHandleNewThread` 为当前或所选项目新建草稿线程并写入引文、跳转到新草稿页）；已有会话列表参考侧栏状态分组口径，将未处理活跃会话排前、已处理/稍后处理默认折叠（搜索时自动展开），每行展示状态点、标题、项目名与相对时间；底部默认勾选「投递后切到目标会话」，取消勾选时保留原页并在 toast 提供「前往该会话」按钮。
- **安卓内置浏览器的「AI」面板（`apps/mobile/src/features/xPanel/`）**：点会话行是把引文写进该会话的输入框；点行尾「+ 子会话」是在它下面新建空白[子会话](research-threads.md)（机器、项目和设置同「空白」新建），引文与所选预设写进子会话草稿，不发送。能新建空白子会话且连接可修改会话的行才有这个按钮，发出新建命令前再按最新列表判断一次。点下就关面板，取引文、新建、写草稿在后台做，**从不自动跳转**：建好后弹提示，点「打开」才过去。不替用户猜「还想不想跳过去」，按页面和弹层去猜总有漏掉的路径。同一主会话从点下起到结束前再点只提示、不重复建，不同主会话各建各的；提示只有一条，后到的顶掉先到的。安卓弹层是独立窗口，开着时提示在它下面，所以带「打开」的提示停 15 秒。没建成时弹窗说明；建好了但引文没写进去时，打开面板点那条子会话本身就能再写；设置 5 秒内没同步到时只提示、不给「打开」，引文已在它的草稿里。「+ 新建草稿」仍是不挂靠的新会话。三种去向取引文时都核对读取那一刻的完整网址，和点击时不同就只留原链接，不把别页的正文或选区记到这个网址名下。

## macOS 浏览器摘录

在内置浏览器工具栏打开「网页摘录」并选「保存选区」，先核对确认框里的原文、页面标题和安全网址。页面或选区变化、预览过期后需重新选择。默认「仅本地」。想要日后在 T3 读回全文，可为这条摘录选择「允许受控读取」。这一选项允许其他获授权的 Haken 调用方读取原文，实际读取仍要求全局和网页开关开启并成功记账。

「已保存的摘录」可在关闭原标签、重新打开浏览器后查看。仅本地条目在获准读取网页来源时显示标题和网址。允许受控读取的条目显示原文，可打开出处或主动引用进草稿。写入草稿前按原记录的时间和内容复核当前读取权限。全量历史超出可读取大小时，可选择本地日期查一天，或指定时间查一分钟。点「全部显示」可清除日期和时间，重新按当前权限读取全部摘录。浏览器保存不需要已有会话。引用使用同一套网页引文卡片，发送由用户操作。

摘录只由 macOS 主窗口发起。主进程读取所属持久化浏览器标签的当前选区，从预览到保存监听顶层导航，确认时复核原页面、选区位置和正文，沿用浏览器公司站点边界。无痕、表单、选区为空、超长、敏感地址及切页中的请求会被拒绝。普通网址由 Haken 规范化，页面内锚点可能被省略。

Haken 是唯一的持久存储。桌面通过 `ingest item` 写入，再通过 `timeline --source web` 受控读取。现有 timeline 不返回入库标识，且仅本地条目没有结构字段。入库标题使用固定的 `T3EXCERPT` 前缀供 CLI 查询，浏览器展示时去除，网页摘录以外的 Haken 调用方可能看到这个前缀。选区正文不会进入前缀。同一网址、原文与隐私选项反复保存会复用入库身份。极密集的一分钟仍可能达到输出上限。连续翻页和原样保留存储标题需 Haken 在受控投影中增加可过滤的实例和分页。

## 上游挂载点

| 文件                                                            | 改动内容                                                      | 增量          |
| --------------------------------------------------------------- | ------------------------------------------------------------- | ------------- |
| `apps/web/src/browser/companion/MoreMenu.cn.tsx`                | fork 自有菜单包装，新增 `<BrowserQuoteMenu />`                | fork 自有文件 |
| `apps/web/src/components/WebQuoteCard.cn.tsx`                   | Web 草稿与已发送共用的网页引文卡片                            | fork 自有文件 |
| `apps/web/src/components/chat/UserMessageReviewCommentCard.tsx` | 对 `isQuoteComment` 分支到 `<WebQuoteCard />`                 | 最小增量      |
| `apps/web/src/components/composerContextPresentation.tsx`       | 草稿 `ComposerReviewCommentDetails` 分支到 `<WebQuoteCard />` | 最小增量      |
| `apps/mobile/src/features/review/WebQuoteCard.cn.tsx`           | Mobile 网页引文卡片                                           | fork 自有文件 |
| `apps/mobile/src/features/review/ReviewCommentCard.tsx`         | 对 `isQuoteComment` 分支到 `<WebQuoteCard />`                 | 最小增量      |
| `packages/shared/src/composerQuote.ts`                          | 新增 `webQuoteDisplay()` 共享展示字段解析                     | fork 自有文件 |
| `fork-notes/browser-bookmarks.md`                               | 补充与本文的交叉链接                                          | fork 自有文档 |
| 上游 `PreviewView.tsx` 等                                       | **无任何新增改动**                                            | `+0 / -0`     |

## 局限与未做

- 仅针对 `x.com` / `twitter.com` 做了站点专用提取器，GitHub / Jira / Confluence 等站点当前走通用正文提取器，后续可按 `PageExtractor` 接口追加进 `SITE_EXTRACTORS`。
- 上游预览标注工具的 `Select / Region / Draw / Erase` 悬浮工具条（`apps/desktop/src/preview/PickPreload.ts`，closed shadow root）与本功能相互独立：它不清除也不会向页面暴露选中元素，因此只要页面还残留非空文本选区，`buildPageQuoteScript()` 仍按「选区优先」返回该文本选区（可在菜单提示或联动前视需要单独设计）。
- 服务端无头浏览器（Canvas/WebRTC 流模式）页面运行在远端宿主机，前端 `<webview>` 桥无法直接读其 DOM，会走「仅网页链接（未能读取正文）」降级路径。
- 未在真实 Electron 桌面端真机上点验 `<webview>.executeJavaScript` 在登录态页面（含 X 长帖、机翻页面）的实际渲染表现；现行测试覆盖了 Node 单测（`parse5` DOM + 脚本序列化）与 Chromium 浏览器测试（真实 iframe DOM + 选区 + 桩 `<webview>`）。
- X 新版的长文和长文预览卡没有快照，预览卡用例的结构是合成的。旧版页面不含引用帖的链接，引文里写「未取到链接」。链接卡片的地址不收。

## 撤回与同步上游

- **撤回**：移除 `MoreMenu.cn.tsx` 中的 `<BrowserQuoteMenu />` 并删除 `apps/web/src/browser/quote/` 与 `fork-notes/browser-quote.md`（或整笔 `git revert` 本提交）。
- **同步上游**：本刀未改任何上游文件；若上游调整 `addQuoteToComposer`、`useHandleNewThread` 或 `resolveThreadStatusPill` 签名，TypeScript 会在 `apps/web/src/browser/quote/` 内直接报出。合并后建议运行：`./node_modules/.bin/vp test run apps/web/src/browser/quote/` 与 `apps/web` 下 `vp test run --project browser src/browser/quote src/browser/bookmarks src/browser/companion`。
