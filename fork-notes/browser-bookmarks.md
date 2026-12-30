# 统一内置浏览器书签

将内置浏览器收拢为通用网页工作底座的第一刀：以一份后端持久化的书签清单作为单一真相源，同时驱动新标签起跳页、地址栏星标收藏与右侧应用栏底部的网页应用。第二刀跨线程网页引文投递与可插拔提取器见 [browser-quote.md](browser-quote.md)，用户方向见总仓 `host/docs/PRODUCT-DIRECTION.md`，本文只写现行结构。

## 现行形态

- **持久化与接口**：`apps/server/src/http/browserBookmarksHttp.cn.ts` 经 `cnRoutes.cn.ts` 挂入 `GET/PUT /api/cn/browser/bookmarks`（上游 `server.ts` 零改动），复用 `authenticateMediaRequest(AuthOrchestrationOperateScope)` 鉴权，响应头固定 `cache-control: no-store`。数据存在服务端 `<stateDir>/cn-browser-bookmarks.json`（v1 结构 `{ version: 1, items }`）。
  - 文件不存在时不主动写盘，直接返回默认书签 `[{ id: "cn-x", title: "X", url: "https://x.com/home", hosts: ["x.com", "twitter.com"], pinToSidebar: true }]`。
  - 文件存在但 JSON 损坏或结构非法时，`GET` 记 warning 日志并返回默认书签及 `degraded: true`，**不覆盖原损坏文件**；由起跳页展示克制提示。
  - `PUT` 使用 `Semaphore.make(1)` 串行，先写同目录临时文件再 `rename` 原子替换；限制请求体 ≤ 64 KiB、书签条数 ≤ 100、`id` 唯一且 1–64 字符、`title` 裁剪后 1–60 字符、`url` 限 `http(s)://` 且 ≤ 2048 字符、`hosts` 规范化为小写去重主机名（空时从 `url` 自动提取）。
- **前端统一 store 与纯逻辑**：`apps/web/src/browser/bookmarks/`（`bookmarkLogic.cn.ts`、`bookmarksClient.cn.ts`、`bookmarksStore.cn.ts`）。清单按环境分存。界面一律经 `useBrowserBookmarks(environmentId)` 取用：有本机环境（主环境或桌面宿主服务）时大家共用它那一份，没有时用该浏览器所在环境的那一份，不会拿别的已连接环境顶替。写操作先显示再保存，失败时撤销失败的那一步并弹出错误提示。
- **新标签起跳页**：`BookmarksEmptyState.cn.tsx` + `BookmarkDialog.cn.tsx` 包装上游 `PreviewEmptyState`。无论是否存在最近访问或本地服务，顶部始终展示「书签」网格与「添加书签」弹窗（标题、网址、Profile 复用 `useBrowserDefaults()`、可选匹配域名、固定到应用栏开关）；默认 Profile 点击走 `onOpenUrl` 在当前空标签直接加载，非默认 Profile 走 `openBrowserTab`；仅在存在最近访问或本地服务时在下方继续渲染 `UpstreamPreviewEmptyState`，避免出现重复的“No preview yet”。
- **工具栏星标收藏**：复用伴随层挂载点 `apps/web/src/browser/companion/MoreMenu.cn.tsx`（上游 `PreviewView.tsx` 零新增行），在伴随侧栏按钮左侧加入 `BookmarkStarButton.cn.tsx`。仅当当前标签有有效 `http(s)://` URL 时可点击，按规范化完整页面 URL 判断是否已收藏，点击切换收藏/取消收藏并弹轻提示。
- **工具栏**：单击即开的「新建网页标签」按钮和列出全部书签的「书签」下拉（`BrowserBookmarksMenu.cn.tsx`）。
- **旧 `rail.json`**：`packages/contracts/src/cn/rail.ts` 的 `_tag: "web"` 分支只用于解码，`rail.logic.ts` 的 `isLegacyRetiredItem` 把它和 `needsYou` 一起过滤，不渲染也不报错。

## 应用栏网页应用

应用栏上部的浏览器入口支持普通浏览和整页浏览。下部的固定网站和 Jira 复用同一套浏览器标签。Jira 由 T3 在标签首页显示工单列表，打开原票时沿用该标签，详见 [Jira 网页应用](jira-panel.md)。

- **清单**：`pinToSidebar: true` 的书签（接口字段名沿用旧名，现在的含义是「固定到应用栏」），顺序就是书签顺序；环境能读工单时加 Jira。Jira 的固定状态和位置存本机 `t3code-cn:web-apps:v1`（位置按清单所属环境分别记），不进书签、不改服务端数据。
- **增删排序**：应用栏 `+` 里勾选书签或 Jira，「Add website…」新建的书签默认固定；右键图标「Unpin」；拖动排序（书签顺序会写回服务端）。一次拖动同时改了网站顺序和 Jira 位置时，保存失败两者一起退回；之后又拖过的结果不受影响。
- **放不下时**：收进「More apps」，内置面板优先占位。菜单里的名称带账号；右键网页应用可「Unpin」或「Move to rail」（换到栏上最后一个网页应用的位置，栏上一个都放不下时没有这一项），右键内置 Browser 仍有整页和取消固定。菜单里的项目不能直接拖回栏上。
- **点击**：已有自己的标签就切过去，正在看它时再点收起面板；没有就新开。快速连点只开一个。绝不在别的标签上加载网址。
- **标签归属**（`cn/rail/webApps.logic.cn.ts`）：按会话记录每个应用占用的标签。网站应用在标签里跳到别处仍归它，取消固定后这个标签也还记在它名下，别的应用拿不走；书签网址或账号改了就另开。没有记录时，只认领网址和账号都一致的现有标签（末尾斜杠忽略），同站的其他页面一律不认，宁可新开。两个账号的同一网站是两个应用、两个标签。
- **固定浏览器**：应用开在固定面板所属会话，能不能点按那个会话所在环境的浏览器权限判断，与屏幕上的会话无关；服务端仍做鉴权。
- **书签写入**（`bookmarksStore.cn.ts`）：没有本机环境时，切到另一环境的会话，应用栏、「More apps」、起跳页、「书签」下拉和星标立即换成那个环境的清单；没读过就空着并显示加载中，不沿用上一个环境的书签。清单没到时改动会被拒绝并提示「书签还在加载」。已打开的新建或编辑弹窗保存到打开时那个环境。每个环境各自排队保存，正在刷新时等刷新成功再发。刷新失败时旧清单仍可浏览、可打开，但不能保存：等着这次刷新的改动和之后的改动都会撤回并提示「书签还在加载，请稍后重试」，同时重新读取，读取成功后由用户重做，不自动补发。每次发「服务端已确认的清单 + 本次改动」，失败只撤销失败的那一步。读取与保存交错时，响应先后说明不了服务端哪份更新，所以一律重新读取，后续保存等重读成功。重读之前，已保存成功的改动留在界面上：期间读到的清单已含这项改动就显示它，不含就显示保存返回的清单；这份只供显示，不作为下次保存的依据，重读失败也一直保留。点星标按保存那一刻的清单决定：同一账号的同一网址已收藏过就不再新增。取消时核对原书签编号、网址和账号，保留手动添加的同网址副本。原书签已删除、改址或换账号时，不发删除请求，也不提示删除成功。接口仍是整份文档覆盖，两台设备同时改，后写的会盖掉先写的。
- **账号与图标**：非默认账号在图标右下角标首字母；图标只用本机浏览器已抓到的站点图标，没有就显示标题首字，不向第三方图标服务请求。
- **会议**：macOS 桌面支持 haken 时，「Meetings」默认固定在这组应用末尾。点开进入整页会议页，不占浏览器标签。窗口高度不足时进入「More apps」。可右键取消固定、从「＋」加回。固定状态存于本机 `t3code-cn:web-apps:v1`，不依赖书签读取或浏览器权限。
- **手机端**：没有应用栏，书签仍在起跳页使用。

![应用栏加号里的内置面板与网页应用](browser-mode/rail-add.png)
![新建网站默认固定到应用栏](browser-mode/add-website.png)
![窗口变矮时的「More apps」与右键菜单](browser-mode/rail-overflow.png)
![固定浏览器时，应用开在固定面板所属会话](browser-mode/pinned-owner.png)
![没有本机环境时切到另一环境，清单没到之前不显示旧书签](browser-mode/switching-environment.png)

### 复验与证据

截图是 2026-12-29 运行整页用例 `cn/rail/webApps.cn.browser.test.tsx` 时临时截取的（Chromium、虚构数据），常驻用例不写图片。网页位置是空白或占位文字，没有在真实 Electron 里打开网页。账号显示「Deleted account」是因为用例里没有建这个账号。

整页用例按桌面版启动（假的 `desktopBridge`），主环境标签是原生绘制的 `server` 标签，与安装版一致；无头（串流）标签另有一条，用假 WebSocket 按服务端规则授予和释放控制权。下表列出回归用例和对应行为。

| 行为                                                 | 用例位置                                 |
| ---------------------------------------------------- | ---------------------------------------- |
| 原生标签点票在当前标签打开，宽窄窗列表位置           | `cn/rail/webApps.cn.browser.test.tsx`    |
| 串流标签窄窗连续点两张票，没有控制权时拒绝并提示     | 同上                                     |
| 没有本机环境时切环境，旧书签不投给新环境的浏览器     | 同上                                     |
| 排序保存失败，网站与 Jira 一起退回                   | 同上                                     |
| 没读到过工单时，离开 Jira 的标签不再算 Jira          | `cn/rail/webApps.logic.cn.test.ts`       |
| 书签改址后开新地址；取消固定的标签不被同站书签拿走   | `cn/rail/webApps.cn.browser.test.tsx`    |
| 连续改动、失败回滚、各环境清单互不影响、读写交错     | `browser/bookmarks/bookmarks.cn.test.ts` |
| 刷新失败后不拿旧清单保存，读取成功后重做不丢新增项   | 同上；另有一条整页用例                   |
| 固定浏览器按来源环境判断权限（修复后补）             | `cn/rail/AppRail.browser.test.tsx`       |
| 溢出菜单账号名、移到栏上、内置项右键整页（修复后补） | `cn/rail/webApps.cn.browser.test.tsx`    |

桌面端跨域保存书签和应用栏配置时，`apps/server/src/httpCors.cn.ts` 仅为 `/api/cn/browser/bookmarks` 和 `/api/cn/rail` 两条保存路径补充 `PUT` 预检。原有的来源检查和接口鉴权保持不变。服务端用例分别验证预检响应，以及通过本地 HTTP 服务写入临时文件、读回和拒绝未授权请求。认证使用测试数据。

**读写交错复验**。下方书签测试使用可控的模拟请求。保存期间切走再切回，分别让读取发生在保存之前、保存之后且另一端已新增书签，再让重读失败。核对已保存的排序、收藏、编辑、取消固定和删除仍在界面生效，失败期间没有继续写入。恢复时再点星标不会新增副本，也不会删除已经换网址或账号的书签。交错读取的旧损坏警告不会覆盖成功保存后显示的正常清单。服务端没有版本号，两端同时改同一条时，重读成功前的显示仍可能和服务端不同。

**跨源保存与重启读回（2026-12-29，`e7ef18447da`）**。无头 Chromium 156 从本机另一端口访问实际 CORS 中间件、书签和应用栏路由。浏览器发出 `OPTIONS` 后，两条路径均收到 `PUT` 并写入临时文件。固定同站的 Mail 和 Calendar，将 Calendar 移到前面，取消固定 Mail，再取消 Files 并把 Diff 移到最前。更换服务进程、清空网页端清单后，读回的网页应用为 Calendar 和 Jira，内置面板为 Diff、Browser、Terminal。两次重放均为 4 项通过。仅换回 `b031ebff67c` 的预检代码后，3 项按预期失败。

开发模式下未获准的来源没有发出写请求。无效或缺失的测试票据得到 401，磁盘文件保持不变。授权、会话、标签调用和 Jira 内容均为测试替身。本次验证了浏览器跨源保存和读回，未验证 Electron 协议或实际账号。

![重启测试服务后重新读回的应用栏，右下角保留 Calendar 和 Jira](browser-mode/rail-after-restart.png)

在仓库根目录可分别复验服务端和界面。跨源联合验证使用一次性双端口环境，不包含在以下命令中。

```sh
vp test run apps/server/src/http.test.ts apps/server/src/http/browserBookmarksHttp.cn.test.ts apps/server/src/http/cnRailHttp.cn.test.ts
cd apps/web
vp test run src/cn/rail src/cn/jira src/browser/companion src/browser/bookmarks src/browser/mode src/browser/pin
```

撤回：`git revert` 引入本节的提交，侧栏左下角入口随之恢复。本机 `t3code-cn:web-apps:v1` 旧版会忽略，书签文件格式没变。只撤回会议入口时，单独 `git revert` 迁移会议入口的提交，麦克风回到左侧栏。

**桌面验收未完成**。早期开发版在临时放宽整个服务端的预检后，使用本地虚构网站验证了同站书签分开、切换后草稿保留和 Jira 连续两次原票导航。最终代码只补两条保存路径。最终版的桌面复验在启动探针阶段停止，未运行应用，不能沿用早期结果。真实登录隔离、原生右键菜单、拖动、无头串流和双机切换均未验。复验图形程序应使用可丢弃的独立系统环境，避免崩溃后由系统在隔离目录外重新启动。

## 上游挂载点

| 文件                                              | 改动内容                                                                                                           | 增量                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `apps/web/src/components/preview/PreviewView.tsx` | 第 81 行 `PreviewEmptyState` 导入改指 `~/browser/bookmarks/BookmarksEmptyState.cn`（第 82 行为既有伴随层菜单导入） | 本次 `+1/-1`（文件累计 `+2/-2`） |
| `apps/server/src/http/cnRoutes.cn.ts`             | 既有 fork 路由聚合，合并 `browserBookmarksRouteLayer`（`server.ts` 0 改动）                                        | fork 自有文件                    |
| `apps/web/src/browser/companion/MoreMenu.cn.tsx`  | 既有 fork 菜单包装，增加 `<BookmarkStarButton />`                                                                  | fork 自有文件                    |
| `packages/contracts/src/cn/rail.ts`               | 保留 `_tag: "web"` 解码兼容并补充一行迁移注释                                                                      | `+1`                             |

## 局限与未做

- 跨线程「一键引用到会话」投递与可插拔站内提取器已作为第二刀拆出实现，详见 [browser-quote.md](browser-quote.md)。
- 旧 `rail.json` 里残留的 `_tag: "web"` 仅被静默过滤，不自动迁移写入 `cn-browser-bookmarks.json`；需在起跳页或地址栏重新收藏一次。
- 未在真实 Electron 桌面端真机点验新标签起跳页、星标按钮与多 Profile 登录态隔离。

## 撤回与同步上游注意点

- **撤回**：还原 `PreviewView.tsx` 第 81 行导入为 `./PreviewEmptyState`，移除 `cnRoutes.cn.ts` 中的 `browserBookmarksRouteLayer`、`MoreMenu.cn.tsx` 中的 `BookmarkStarButton`（或整笔 `git revert` 引入书签的提交）。用户目录中的 `cn-browser-bookmarks.json` 为独立文件，不影响上游状态库。
- **同步上游**：
  - `PreviewView.tsx` 冲突时取上游版本后重改两行 fork 导入（`PreviewEmptyState`、`PreviewMoreMenu`）；若上游调整了 `PreviewEmptyState` 的 props，TypeScript 会在 `BookmarksEmptyState.cn.tsx` 的 `ComponentProps<typeof UpstreamPreviewEmptyState>` 处直接报出。
  - `apps/web/src/cn/rail/` 为 fork 自有模块。`components/RightPanelTabs.tsx` 有一行 `useWebAppTabTitle` 接线，让空白的 Jira 标签显示「Jira」。
  - 合并后建议运行：`vp test run apps/server/src/http/browserBookmarksHttp.cn.test.ts` 与 `apps/web` 下 `vp test run --project browser src/browser/bookmarks src/browser/companion src/cn/rail`。
