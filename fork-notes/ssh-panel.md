# 左侧远程终端（SSH）

桌面端左侧栏的 S1 远程终端图标（`SquareTerminalIcon`）打开一个独立面板：选主机，用 T3 本机终端登录 SSH，同时在左侧显示同一主机的远程文件树。远端不需要装 T3。右侧 Jira 与本面板无关。

## 现行形态

- **入口与返回**：会话头部（搜索框右侧、项目范围菜单旁）的 S1 图标打开面板；面板里同一图标高亮，点它回会话列表。打开时只给会话头部与会话列表加 `hidden`，列表不卸载，滚动与展开状态保留。`Sidebar.tsx` 里只有挂载点，其余都在 `apps/web/src/cn/ssh/`。
- **主机**：复用 `desktopSshHostsStateAtom`，每次打开面板重读 SSH 配置。只列 `source === "ssh-config"` 且别名不是 IP 的显式别名（排除 known-hosts 与 IP，与后端 `validateSshAlias` 一致），否则后端会拒绝；前端不对其他主机发任何命令。有搜索框；收藏是本机偏好（`localStorage` 键 `t3code:cn:ssh:v1`，只存别名），收藏的排前面。
- **登录**：用户点主机才动作，不自动连。为这台主机（线程 × 环境）新开一个专用终端，写入 ` exec ssh -- <别名>`，不向用户现有的 shell 注入。终端里的 `ssh` 是正常交互登录，读用户与系统的完整 ssh 配置，主机指纹确认、密码登录都在终端里完成。`exec` 让 ssh 取代登录 shell，断开或失败后终端进入 exited。
- **状态只说终端**：`running` 只表示终端在跑，此时可能还停在主机指纹或登录提示，所以面板写「启动中」「终端运行中」「已结束」，不写「已连接」。
- **跟随底部终端**：选中的主机取自终端抽屉里真正的 `activeTerminalId`（`useTerminalUiStateStore` + `selectThreadTerminalUiState`）。手动切到别的 SSH 终端，主机高亮与文件树一起切；切到普通终端，面板不显示任何主机，不冒充远端。从面板点主机仍会打开或切回对应终端。
- **不误杀终端**：不调用 `closeTerminalSession`（它会删历史并发 `exit`）。再点同一主机：终端还开着且状态未知或晚到就复用，已结束才新开一个，旧终端留在抽屉里由用户自己关。写命令前核对仍是自己分配的终端、会话仍是启动中、终端没被关，否则放弃写入。
- **不永久启动中**：连接被中断、终端打开失败、写入被拒、终端被关闭，会话都会落到失败并给出提示。抽屉会回收显示编号，每次启动 SSH 都使用带 UUID 的终端 ID。会话按完整 ID 记录，只有启动中的会话能被结果覆盖，过期回调改不了重连后的会话。
- **权限与前提**：需要有 `window.desktopBridge`、线程所在环境就是 `localEnvironmentIdAtom` 的本机环境、同时具备终端读取与终端操作两项权限（`useKnownTerminalSessions` 依赖读权限，操作权限不会推出读权限）、非 Windows（`exec` 是 POSIX 用法）。还要求线程已存在且属于某个项目，终端才能打开；草稿或无项目线程只提示原因。不满足时只显示原因，不发任何请求。按「环境 × 线程」用 `sshSessionKey`（JSON 编码，避免冒号冲突）重挂，旧线程的异步结果不会写进新线程。
- **文件树**：`POST /api/cn/ssh/list`，body `{alias, path?}`，省略 `path` 看 home；成功 `{path, entries:[{name, kind}], truncated}`，失败 `{error}`。树只在终端运行中时挂载，目录按需展开，切主机、切线程、重连时中止旧请求。返回数据逐项校验，拒绝 `.` 与 `..` 条目，`joinSshPath` 不产生多斜杠（`/C:/` + `x` → `/C:/x`）。`truncated` 时提示「仅显示部分条目」。首次读取失败时显示提示与显式「重试」按钮（树头部另有刷新图标，不依赖悬停）。
- **别名安全**：`isSafeSshAlias` 只放行 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` 且不是 IPv4；登录命令与列目录请求都先过它，列目录客户端再校验环境是本机，别名不会发给其他服务器。

## 本机平台与远端

- 本机（跑 T3 的机器）：只支持 POSIX 桌面端，Windows 禁用。终端里的 ssh 用完整的正常配置。
- 远端：可以是 Linux，也可以是装了 OpenSSH 的 Windows，后者目录路径形如 `/C:/Users`。
- 文件树与终端是两条独立连接：树走非交互的只读 SFTP，所以只能用密钥或 Agent 免密登录，不会弹密码或二次验证，且需要主机已在 known_hosts 里。因此首次连接要先在终端里确认指纹并登录，再点刷新或重试；失败就显示错误，不假装已连接。

## 目录接口

`apps/server/src/http/cnSshHttp.cn.ts` 与 `apps/server/src/cn/ssh/`：需要终端操作权限；别名必须是 `ssh-config` 里的显式非 IP 别名；用 `ssh -F ~/.ssh/config` 只读用户配置，不读系统配置；`BatchMode=yes`、`StrictHostKeyChecking=yes`，关闭密码与键盘交互、Agent 与 X11 转发，不跑 RemoteCommand；链接只读不跟随；条目最多 500 条，超出置 `truncated`；Windows 路径规整为 `/C:/` 形式。路由在 `apps/server/src/http/cnRoutes.cn.ts` 里挂载。

## 已知局限

- S1 图标样张不在仓库内，当前用 lucide `SquareTerminalIcon`。
- 文件树只读，不做打开、编辑、上传下载；链接项不展开。
- 会话记录只在内存，刷新页面后不认领之前的主机终端，需要再点主机（旧终端留在抽屉里，可手动关）。
- 终端启动需要已有项目与已有线程；终端里的登录状态面板无法得知，只能看终端自己的状态。

## 验收记录

下图来自 Chromium 组件测试，使用虚构主机和目录。测试覆盖收藏、切换 SSH 终端、切到普通终端、启动中关闭后普通终端复用编号、面板隐藏时关闭再重开同编号终端，以及目录读取失败后重试。

![选中 alpha 后显示该终端的目录树，收藏的 gamma 排在最前](ssh-panel/running.png)

在仓库根运行后端用例，在 Web 目录运行前端用例。

```sh
vp test run apps/server/src/cn/ssh/sshList.cn.test.ts apps/server/src/http/cnSshHttp.cn.test.ts
cd apps/web
vp test run src/cn/ssh src/cn/sidebarTabs/SidebarBucketTabs.browser.test.tsx
```

另在 macOS 本机用 OpenSSH 的 `sftp-server -R` 代替远端传输，经过实际 HTTP 路由和前端目录解析函数，核对匿名请求 401、只读权限和未列出的别名 403，以及含中文、空格、反斜杠的目录。另测了符号链接与条目截断。没有连接真实主机，未验证实际 SSH 登录、Windows 远端和桌面端整机操作。

## 撤回

1. 删除 `apps/web/src/cn/ssh/`。
2. 还原 `apps/web/src/components/Sidebar.tsx` 里 `SshSidebarPanel`、`SshSidebarToggle`、`useSshStore` 三处引用，以及 `sshOpen` 的 `hidden` 条件。
3. 删除 `apps/server/src/http/cnRoutes.cn.ts` 里的两处挂载（导入与 `Layer.mergeAll` 中的 ssh 路由层）。
4. 删除后端 `apps/server/src/http/cnSshHttp.cn.ts`、`apps/server/src/cn/ssh/`（含 `cnSshHttp.cn.test.ts`）。
