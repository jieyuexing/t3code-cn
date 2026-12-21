# 通用内置浏览器跨线程网页引文投递

作为内置浏览器收拢底座的第二刀，把「网页 → 会话」的跨线程引文闭环打通：用户在内置浏览器里浏览任意网页（X、文档、GitHub、文章、公司内网页面）时，可一键把当前选区、当前 X 帖子或当前网页正文做成标准 `quote:` 网页引文，投递到当前会话、任意已有会话或新建草稿会话的输入框中，绝不自动发送。相关书签与伴随侧栏说明见 [browser-bookmarks.md](browser-bookmarks.md) 与 [browser-companion.md](browser-companion.md)。

## 现行形态

- **可插拔提取器注册表（`apps/web/src/browser/quote/extractors/`）**：借鉴 Defuddle 分层，全部采用无外部依赖、不修改页面 DOM 的只读纯前端逻辑，可通过 `SITE_EXTRACTORS` 与 `createExtractorRegistry` 扩展更多站点（后续接 GitHub / Jira / 文档站只需新增一个 `PageExtractor` 模块并注册进数组）：
  1. **选区优先**：只要页面存在非空选区（`window.getSelection().toString().trim()`），直接返回 `kind: "selection"`（保留原文 + 页面标题 + URL + 来源标签「网页选区」）。
  2. **站点专用提取器（首个实现：`xPostExtractor.cn.ts`）**：匹配 `x.com` / `twitter.com`（含子域）。帖子详情页（`/status/<id>` 含 `/photo/N`）按带 `<time>` 的 `/status/<id>` 链接定位主帖 `<article>`，通过 `quoteBlocks` 严格隔离引用帖区域（主帖无正文时留空，不用引用帖正文或引用帖 `/status/` 链接顶替）；保留作者名与 `@handle`、规范 `https://x.com/.../status/...` 链接、媒体摘要（图片数 / 视频标记）、单独的「引用的帖子」段落、机翻标记（来源标注「X 页面机翻」）与长帖/X Article「正文可能不全」提示。非详情页（如主页时间线）取视口内最靠上的可见帖子，无法定位时安全降级为页面标题与 URL，并提示点进帖子详情页或先划选文字。
  3. **通用正文提取器（`genericArticleExtractor.cn.ts`）**：未命中站点提取器时，优先定位 `<article>` / `<main>` / `[role="main"]` / 正文密度最高容器，`cloneNode(true)` 后剔除 `<nav>`、`<aside>`、`<footer>`、`<script>`、`<style>`、`<noscript>`、`[aria-hidden="true"]` 与明显导航/弹窗/广告/侧栏噪音，提取 `og:title` / `twitter:title` / `document.title` 与作者元数据，保留标题层级、段落、列表、围栏代码块（` ``` `）与关键 `http(s)://` 链接；正文统一按 8000 字符限长（`PAGE_QUOTE_MAX_TEXT_CHARS`），超长截断并标注「正文已截断」。
- **桌面 `<webview>` 读取与降级桥（`readPreviewPageQuote.cn.ts`）**：经 `buildPageQuoteScript()` 将选区检查、`SITE_EXTRACTORS` 与 `genericArticleExtractor` 序列化为自包含 IIFE，查找 `webview[data-preview-tab="<runtimeTabId>"]`（回退 `webview[data-preview-server-tab="<tabId>"]`）并在 3000ms 超时保护下调用 `executeJavaScript(..., false)` 只读求值；若在服务端无头浏览器标签、无 `<webview>`、超时或脚本异常时，优雅降级为 `{ kind: "fallback", title, url, text: url, source: "仅网页链接（未能读取正文）", fallback: true }`。
- **跨线程标准 `quote:` 投递（`quoteDelivery.cn.ts`）**：所有投递均调用 `apps/web/src/browser/composerQuote.ts` 的 `addQuoteToComposer`（底层生成 `sectionId: "quote:<id>"` 的 `ReviewCommentContext` 写入 `useComposerDraftStore`，并立刻读回核验是否写入成功），只写草稿，绝不自动发送。
- **引文卡片展示（Web 草稿/已发送 + Mobile）**：`packages/shared/src/composerQuote.ts` 的 `webQuoteDisplay()` 统一解析标题、可点击 `http(s)` 网址与来源标签；Web 端 `UserMessageReviewCommentCard.tsx` 与 `ComposerReviewCommentDetails` 共用 `apps/web/src/components/WebQuoteCard.cn.tsx`（不拼工作区路径、不走 `ReadOnlySourcePreview`、不加 `text` 代码块围栏），Mobile 端 `ReviewCommentCard.tsx` 分支到 `apps/mobile/src/features/review/WebQuoteCard.cn.tsx` 同步渲染并支持点开外链。
- **工具栏入口与目标会话弹窗（`BrowserQuoteMenu.cn.tsx` + `QuoteTargetDialog.cn.tsx`）**：
  - 入口已升级为带文字的「AI」按钮（菜单项与预置提示词见 [browser-mode.md](browser-mode.md)），挂在 fork 自有 `apps/web/src/browser/companion/MoreMenu.cn.tsx` 中（上游 `PreviewView.tsx`、`PreviewChromeRow.tsx` 零改动）；仅在有效 `http(s)://` URL 时可点击。
  - 「引用到当前会话」一键提取并写入当前线程草稿，弹轻提示标明来源类型。
  - 「发送到其他会话…」先提取内容并打开弹窗：顶部展示来源标签、提示徽标、标题、URL 与正文前 3 行预览；支持按标题/项目名实时过滤；支持「+ 新建会话」（沿用 `useHandleNewThread` 为当前或所选项目新建草稿线程并写入引文、跳转到新草稿页）；已有会话列表参考侧栏状态分组口径，将未处理活跃会话排前、已处理/稍后处理默认折叠（搜索时自动展开），每行展示状态点、标题、项目名与相对时间；底部默认勾选「投递后切到目标会话」，取消勾选时保留原页并在 toast 提供「前往该会话」按钮。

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

## 撤回与同步上游

- **撤回**：移除 `MoreMenu.cn.tsx` 中的 `<BrowserQuoteMenu />` 并删除 `apps/web/src/browser/quote/` 与 `fork-notes/browser-quote.md`（或整笔 `git revert` 本提交）。
- **同步上游**：本刀未改任何上游文件；若上游调整 `addQuoteToComposer`、`useHandleNewThread` 或 `resolveThreadStatusPill` 签名，TypeScript 会在 `apps/web/src/browser/quote/` 内直接报出。合并后建议运行：`./node_modules/.bin/vp test run apps/web/src/browser/quote/` 与 `apps/web` 下 `vp test run --project browser src/browser/quote src/browser/bookmarks src/browser/companion`。
