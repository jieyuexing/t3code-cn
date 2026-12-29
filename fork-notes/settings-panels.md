# fork 定制在设置页的露出

用户 12-11「我希望这些定制化的功能在这个面板里都能有体现 而不是我们私自修改藏起来」。fork 扩大了含义或默认就开的行为，在设置页都要看得到。

## 放在哪

| 定制                                | 位置                                                                    | 形态                                     |
| ----------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------- |
| Prompt suggestions 与顾问开关的分工 | 该开关下方（`status` 槽）说明；`/settings/assistant` 顶部「上下文顾问」 | 说明；顾问开关（默认关，存服务端）       |
| 派活均衡、派活档位、跨机器分流      | `/settings/assistant`「派活与额度」                                     | 只读，读 `GET /api/cn/status`            |
| 设备负载与 Docker 容器              | 设置 › 环境 › 列表                                                      | 资源条沿用轻量采样，Docker 手动刷新      |
| 划词学英语                          | 浏览器 › Browsing                                                       | 开关、可逐个移除的屏蔽网站清单、⌥E 说明  |
| 油猴与 haken 翻译桥                 | 浏览器 › Browsing                                                       | 只读状态，仅桌面版                       |
| Prompt Refiner                      | 键位 › `composer.refine`                                                | 可改键，默认 `mod+shift+y`               |
| Antigravity 闲置压缩                | Compact idle threads 下方（`status` 槽）                                | 说明                                     |
| 回合速率                            | 通用 › Display                                                          | 开关，默认开                             |
| 实时分段汇总                        | 聊天 › Activity                                                         | 开关，默认开                             |
| `t3.json` 的 `disableCheckpoints`   | 项目页「检查点」                                                        | 只读，按检出显示                         |
| 公司 VPN 开关与隧道流量             | 设置 › 环境 › 拓扑图选中机器的详情                                      | 开关、隧道总流量、最近连接；需本机配置   |
| haken 会议与翻译                    | 设置 › Agents › Meetings & Translation（`/settings/haken`）             | 仅 macOS 桌面端；详见 `haken-desktop.md` |

## 口径

- 环境列表显示本机和已连接远端的 CPU、内存及 T3 数据卷。进度条表示已用比例，磁盘数字标注可用空间。地图和诊断入口保持原样。两个手机端（`apps/mobile`、`apps/mobile-nitro`）保存了两台及以上环境时，环境列表顶部的「设备负载」区逐台对照 CPU 和可用内存，磁盘只在告警时出现；点一行进该环境页（单机资源详情只有 `apps/mobile` 有）。页面可见且应用在前台时，每 15 秒刷新一次。页面被遮挡时首次加载或 Nitro 重连可能读取一次。返回页面会重新读取，刷新失败时保留旧数并标采样时间。
- 网页和桌面端有多台机器时，点开侧栏「负载过高」等告警，可对照各机 CPU、内存及 T3 数据卷余量。弹层只在展开时订阅已连接且可读的机器，收起后解除该处订阅。静音仅隐藏通知，查看负载不会派发或迁移任务。
- 仅当本地环境是 `m3max` 且 CPU 严重告警未静音时，弹层最多列出三条下轮分工建议。点标题回原会话，派发由人决定。macOS 没有 Linux cgroup 的会话 CPU 数据，建议依据运行中可见会话的标题和后台命令，不能据此认定哪个会话拖慢了机器。
- 目标机须在线、有读写权限、各项均无压力、读数不超过 20 秒，且 CPU 占用低于 60%、可用内存至少 25% 且不少于 2 GiB。符合条件时，建议把 `game-planet` 的 Linux 测试或构建交给 `etec2037`，把已提交版本的浏览器走查交给 `mbp2015`。`bianliang` 批量渲染需先确认台式机有对应素材和工具。
- 点设备行的 Docker「刷新」才向该环境发送 `POST /api/cn/docker/ps`，需该环境的 `terminal:operate` 权限和支持此接口的服务端。展开容器列表只显示上次查询的名称、镜像和状态。Windows 查询正在运行的默认 WSL 发行版，Linux 和 macOS 查询本机 Docker 套接字。不会自动启动 Docker、提权或连接其他 Docker 主机。
- **Windows 刷新可能唤醒 WSL**。客户端点击刷新后，服务端先用 `wsl.exe --list --running --verbose` 检查默认发行版，若已停止就跳过。若它在检查后、执行 `wsl.exe --distribution … --exec …` 前恰好停止，第二次调用仍可能把它启动。[WSL 命令](https://learn.microsoft.com/windows/wsl/basic-commands)没有在执行时强制“仅限已运行”的选项。需要保持关停时请勿点击 Docker 刷新，打开列表和展开已有结果都不会触发查询。
- Docker 查询与主机资源协议分开。旧客户端沿用原来的负载摘要，不发这个请求。新客户端查询旧服务端时，HTTP 404 或 405 显示版本不支持，成功响应缺少必需字段显示数据无效。只有成功返回空容器数组才表示没有运行中的容器。
- 组件、文案与本机开关在 `apps/web/src/cn/settings/`。文案按 `useLocale()` 切中英，放 `copy.cn.ts`，不进上游词表；只有键位标签和 refiner 提示两条进了 11 份上游词表。
- 来源是 `universe render` 生成的文件或 `t3.json` 的项只读，不做开关。服务端状态由 `apps/server/src/http/cnStatusHttp.cn.ts` 提供，需 `diagnostics:read`。
- 显示类开关存本机 `localStorage`（`t3code-cn:show-turn-speed:v1`、`t3code-cn:show-live-step-digest:v1`），默认开，关掉即上游原样。
- 说明挂在 `SettingsRow` 的 `status` 槽，不改上游 description 原文，避免改动词表键。

## 「定制」标签

fork 新增或改过的设置项，在标题后挂一枚小灰标签（用户 12-11「我们 fork 定制的地方的面板要不要加一个括号备注这是定制的」，选小灰标签）。**新增 fork 设置项要带这个标签。**

- 组件 `apps/web/src/cn/settings/CustomTag.cn.tsx`，文案「Custom」走上游词表（11 个语言目录，zh「定制」）。标签只在 DOM 里，设置搜索按静态索引走，不会命中它。
- 整段都是 fork 的（App rail、上下文顾问、Prompt advisor / refiner / Session sprite、派活与额度、检查点）标在段标题（`SettingsSection` 的 `titleAction`）；混在上游段里的单行标在行标题后（`SettingsRow` 的 `badge`，上游多 4 行）；挂在上游行 `status` 槽里的说明（Prompt suggestions、Antigravity 闲置压缩）把标签放在说明开头；侧栏面板「列表与分组」每个开关各一枚。
- 上游原有的开关本身不贴标签，哪怕 fork 改过它的说明。

## 公司 VPN 开关与隧道流量

给一台装了固定开关脚本的 Windows 网关机用，脚本在仓外。开关和采样由**提供界面的那台服务**经自己的 SSH 执行，目标机的 T3 不用升级。

脚本接收 `status|on|off`。`status` 开头依次是两行计划任务 `名称: 状态`、`openvpn.exe: N`、若干 `TAP:` 行、`tunnel: OK|DOWN|off`、可选 `auth failures: N`，之后的日志不读；`on` 超时退出码为 2。

### 启用与回退

在提供界面的服务的状态目录放 `cn-vpn-switch.json`（桌面版为 `~/.t3/userdata/`），键是目标环境 id（其 `/.well-known/t3/environment` 返回的 `environmentId`）：

```json
{
  "<environmentId>": {
    "ssh": "<ssh 别名>",
    "script": "C:\\path\\to\\vpn-switch.ps1",
    "tasks": ["<任务一>", "<任务二>"],
    "tunnel": { "adapter": "{<网卡 GUID>}", "routes": ["<隧道网段>", "<推送路由>"] }
  }
}
```

每次请求时读取，不用重启；删掉文件即停用。没有 `tunnel` 就只有开关。开关的手动回退：`ssh <别名> 'powershell -NoProfile -ExecutionPolicy Bypass -File <脚本> on'`。

`routes` 里的网段必须全部在该网卡的路由表上，要写进本线路独有的一条（如隧道地址网段），备用线路复用同一网卡时才认得出来。

### 权限与行为

- 服务端每个动作都要求**本服务**会话同时有 `relay:configure` 和 `terminal:operate`。目标环境会话要有 `terminal:operate`（标准配对即有，只读没有），这一层只在界面判断。
- 开关表示两个任务是否都启用，旁边是脚本实测的隧道状态；任务缺失、未知或两者不一致显示异常。开启、重连、关闭都先确认。
- 接口 `POST /api/cn/host/vpn`，不做 MCP 工具；请求只带环境 id 和动作。同一目标同时只跑一个开关动作，页面断开也会跑完。脚本本身没有锁，目标机上直接操作不受约束。
- 只在详情面板可见时采样（上次结束 4 秒后再来）。连接只在展开后读取，浏览器内存最多 20 条，折叠即清空；权限或配置撤销后整行移除。服务端不落盘、不记日志。

### 能看到什么

- 流量是指定网卡的计数，含目标机自身和转发的流量。
- 网关侧是本地地址为隧道地址的已建立 TCP 连接。经 Tailscale 转发的显示为 `tailscaled`，认不出原始设备。
- 本机侧（仅 macOS 服务端）按路由**推断**：`lsof` 中源地址为本机 Tailscale IP、目的在 `tunnel.routes` 内、且所有节点里最长前缀只属于网关节点的连接。网关节点按 `ssh -G` 主机名匹配；认不出就提示没能核对。
- 都是采样瞬间的快照，没有 UDP，短连接会漏。指定隧道没连通时两侧都不读连接。

## 同步上游时

- VPN 接线共 2 处：`hostPowerHttp.cn.ts` 末尾把 VPN 路由并进 `hostPowerRouteLayer`，`EnvironmentsMapDetails.tsx` 在 `Reconnect` 后挂一行 `EnvironmentVpnRow`；另有 `hostPowerClient.cn.ts` 导出 `readHostPowerAccess` 供复用。

- `settingsLayout.tsx` 的 `badge` 4 行：冲突取上游，再插回 prop、类型和 `{badge}` 渲染。

- 上游接线都是 1 行挂载或 1 行 import：`SettingsPanels.tsx`（`CnSlots.*`）、`LabsSettingsPanel.tsx`、`IntegrationsSettings.tsx`、`ProjectSettingsPanel.tsx`、`TimelineWorkGroupRows.tsx`（开关 hook 和条件各 1 处），键位三处见 `prompt-assistant.md`。
- 上游 #53066 把 Prompt suggestions 挪到 Threads 并默认开：冲突时取上游，把 `status={<PromptSuggestionsNote />}` 挂到新位置；文案没写它在哪个页面，不用改。顾问已有自己的开关，不受这次默认值改动影响（见 `prompt-assistant.md`「上下文顾问」）。
- 「派活与额度 › 跨机器分流」的开关状态与实际派活用同一个判断（`environmentBalancer.cn.ts` 的 `spreadAllowed`）：策略开着，且策略跟随「连接」里的 Load balancing 时该开关也开着。
- `usePromptSuggestion.ts`（上游）多 1 行 import、2 行读顾问开关：上游建议订阅在顾问开着时也打开。
- 派活被拒或改派的原因只在工具返回里，没有落盘，所以设置页不显示最近事件。
