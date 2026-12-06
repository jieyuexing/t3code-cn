# 统一内置浏览器书签

将内置浏览器收拢为通用网页工作底座的第一刀：以一份后端持久化的书签清单作为单一真相源，同时驱动新标签起跳页、地址栏星标收藏与桌面版侧栏左下角快捷入口；并拆除右侧应用栏的第二套网页应用入口。第二刀跨线程网页引文投递与可插拔提取器见 [browser-quote.md](browser-quote.md)，用户方向见总仓 `host/docs/PRODUCT-DIRECTION.md`，本文只写现行结构。

## 现行形态

- **持久化与接口**：`apps/server/src/http/browserBookmarksHttp.cn.ts` 经 `cnRoutes.cn.ts` 挂入 `GET/PUT /api/cn/browser/bookmarks`（上游 `server.ts` 零改动），复用 `authenticateMediaRequest(AuthOrchestrationOperateScope)` 鉴权，响应头固定 `cache-control: no-store`。数据存在服务端 `<stateDir>/cn-browser-bookmarks.json`（v1 结构 `{ version: 1, items }`）。
  - 文件不存在时不主动写盘，直接返回默认书签 `[{ id: "cn-x", title: "X", url: "https://x.com/home", hosts: ["x.com", "twitter.com"], pinToSidebar: true }]`。
  - 文件存在但 JSON 损坏或结构非法时，`GET` 记 warning 日志并返回默认书签及 `degraded: true`，**不覆盖原损坏文件**；由起跳页展示克制提示。
  - `PUT` 使用 `Semaphore.make(1)` 串行，先写同目录临时文件再 `rename` 原子替换；限制请求体 ≤ 64 KiB、书签条数 ≤ 100、`id` 唯一且 1–64 字符、`title` 裁剪后 1–60 字符、`url` 限 `http(s)://` 且 ≤ 2048 字符、`hosts` 规范化为小写去重主机名（空时从 `url` 自动提取）。
- **前端统一 store 与纯逻辑**：`apps/web/src/browser/bookmarks/`（`bookmarkLogic.cn.ts`、`bookmarksClient.cn.ts`、`bookmarksStore.cn.ts`）。默认向 `localEnvironmentIdAtom`（主环境或桌面宿主服务）拉取与保存，缺省时回退到当前已连接环境；写操作串行乐观更新，失败时回滚至最后一次服务端确认快照并弹出 `toastManager` 错误提示。
- **新标签起跳页**：`BookmarksEmptyState.cn.tsx` + `BookmarkDialog.cn.tsx` 包装上游 `PreviewEmptyState`。无论是否存在最近访问或本地服务，顶部始终展示「书签」网格与「添加书签」弹窗（标题、网址、Profile 复用 `useBrowserDefaults()`、可选匹配域名、固定到侧栏开关）；默认 Profile 点击走 `onOpenUrl` 在当前空标签直接加载，非默认 Profile 走 `openBrowserTab`；仅在存在最近访问或本地服务时在下方继续渲染 `UpstreamPreviewEmptyState`，避免出现重复的“No preview yet”。
- **工具栏星标收藏**：复用伴随层挂载点 `apps/web/src/browser/companion/MoreMenu.cn.tsx`（上游 `PreviewView.tsx` 零新增行），在伴随侧栏按钮左侧加入 `BookmarkStarButton.cn.tsx`。仅当当前标签有有效 `http(s)://` URL 时可点击，按规范化完整页面 URL 判断是否已收藏，点击切换收藏/取消收藏并弹轻提示。
- **桌面侧栏左下角入口**：`apps/web/src/components/sidebar/SidebarWebEntries.cn.tsx` 与 `sidebarWebEntries.logic.cn.ts` 彻底删除写死的 `SIDEBAR_WEB_ENTRIES` / `X_WEB_ENTRY`，改为订阅统一书签 store 并过滤 `pinToSidebar === true`。仅桌面版渲染，无会话或远端无头浏览器环境置灰并悬停提示；图标按域名匹配 `x.com`/`twitter.com`（含子域）显示 X 标志，其余站点显示 `Globe`；点击时用 `findBookmarkTab` 优先切到当前会话匹配 `hosts` 的已有标签，否则按书签配置的 `profileId` 调用 `openBrowserTab`。
- **与旧应用栏网页应用的关系**：已删除 `RailWebAppDialog.tsx`、`webAppTabs.ts` 及 `AppRail` / `RailPinPopover` / `rail.logic.ts` 中的网页应用 UI 与操作路径，`builtin: "browser"` 按钮重新匹配所有 `preview` 标签。`packages/contracts/src/pluginHost/rail.ts` 中的 `_tag: "web"` 分支仅保留用于解码旧 `rail.json`，并在 `rail.logic.ts` 的 `isLegacyRetiredItem` 中与 `needsYou` 一同只读过滤丢弃，不渲染也不报错。

## 上游挂载点

| 文件                                                | 改动内容                                                                                                           | 增量                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `apps/web/src/components/preview/PreviewView.tsx`   | 第 81 行 `PreviewEmptyState` 导入改指 `~/browser/bookmarks/BookmarksEmptyState.cn`（第 82 行为既有伴随层菜单导入） | 本次 `+1/-1`（文件累计 `+2/-2`） |
| `apps/web/src/components/sidebar/SidebarChrome.tsx` | 既有 `<SidebarWebEntries />` 接线，本次无新增改动                                                                  | 累计 `+2`                        |
| `apps/server/src/http/cnRoutes.cn.ts`               | 既有 fork 路由聚合，合并 `browserBookmarksRouteLayer`（`server.ts` 0 改动）                                        | fork 自有文件                    |
| `apps/web/src/browser/companion/MoreMenu.cn.tsx`    | 既有 fork 菜单包装，增加 `<BookmarkStarButton />`                                                                  | fork 自有文件                    |
| `packages/contracts/src/pluginHost/rail.ts`         | 保留 `_tag: "web"` 解码兼容并补充一行迁移注释                                                                      | `+1`                             |

## 局限与未做

- 跨线程「一键引用到会话」投递与可插拔站内提取器已作为第二刀拆出实现，详见 [browser-quote.md](browser-quote.md)。
- 旧 `rail.json` 里残留的 `_tag: "web"` 仅被静默过滤，不自动迁移写入 `cn-browser-bookmarks.json`；需在起跳页或地址栏重新收藏一次。
- 未在真实 Electron 桌面端真机点验新标签起跳页、星标按钮与多 Profile 登录态隔离。

## 撤回与同步上游注意点

- **撤回**：还原 `PreviewView.tsx` 第 81 行导入为 `./PreviewEmptyState`，移除 `cnRoutes.cn.ts` 中的 `browserBookmarksRouteLayer`、`MoreMenu.cn.tsx` 中的 `BookmarkStarButton`，恢复 `SidebarWebEntries.cn.tsx` 与 `rail/`（或整笔 `git revert` 本提交）。用户目录中的 `cn-browser-bookmarks.json` 为独立文件，不影响上游状态库。
- **同步上游**：
  - `PreviewView.tsx` 冲突时取上游版本后重改两行 fork 导入（`PreviewEmptyState`、`PreviewMoreMenu`）；若上游调整了 `PreviewEmptyState` 的 props，TypeScript 会在 `BookmarksEmptyState.cn.tsx` 的 `ComponentProps<typeof UpstreamPreviewEmptyState>` 处直接报出。
  - `apps/web/src/pluginHost/rail/` 为 fork 自有模块，合并上游时注意不要重新引入网页应用入口。
  - 合并后建议运行：`vp test run apps/server/src/http/browserBookmarksHttp.cn.test.ts` 与 `apps/web` 下 `vp test run --project browser src/browser/bookmarks src/browser/companion src/pluginHost/rail`。
