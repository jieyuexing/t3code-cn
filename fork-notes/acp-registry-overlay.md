# CN Supplemental ACP Registry Overlay

## 目的与定位

部分国产 coding agent harness（如 DeepSeek 官方 `deepseek-harness` / `@deepseek-ai/dsh`）已支持 ACP 协议，但尚未进入上游官方 ACP Registry（`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`）。

本 fork 采用**极弱侵入的 Registry Overlay**方案而非新增内置 provider driver，使这类工具直接复用 T3 原生 ACP Registry 的搜索排序、自动 `npx`/`binary` 安装、版本校验、运行时隔离与登录向导，同时保持每日同步上游 nightly 几乎零冲突：

- 仅在内存消费侧合并补充条目，不改写内存缓存 `registryState.index` 与磁盘缓存 `registry.json`；
- 合并优先级：**官方 ACP Registry 条目 > 外部热更新 JSON 文件 > 内置默认清单**；一旦官方收录同 `id` 条目，自动让位；
- 默认内置 `deepseek-harness`（`0.2.2-rc.5`，`@deepseek-ai/dsh@0.2.2-rc.5 --profile acp`，不提供外部 `icon`，由客户端显示本地鲸鱼图标）。

## DeepSeek Harness 本地图标

Web、桌面和两套移动端按 ACP 现有校验得到的 `deepseek-harness` 标准图标地址精确匹配，命中时只绘制随包路径。移动端搜索结果缺少图标时用同一 ID 补齐地址。其他地址沿用上游加载和回退。服务端、CDN 校验、CSP 与用户配置均不变。

路径在 `packages/client-runtime/src/state/deepSeekHarnessIcon.cn.ts`，取自官方 `@deepseek-ai/dsh-web-frontend@0.2.2-rc.5/dist/favicon.svg`，版权见 `third-party-licenses/deepseek-harness-0.2.2-rc.5.txt`。升级时核对 SVG 的 viewBox 和 path。若官方注册表收录并提供同地址图标，可撤回本地图标提交，保留注册表补充逻辑。

## DeepSeek API 余额

「用量 → 限制」在 Web、桌面和两套移动端显示总可用余额、充值余额、赠送余额、账户状态与最近更新时间。金额沿用 DeepSeek 回执的 CNY 或 USD 小数文本。同一个已配置 Key 在所选环境中的多份回执只显示一次，优先使用最近的成功回执。不同 Key 没有共同的账户 ID，单独显示且不加总。失败显示查询失败，账户返回的真实零余额仍显示为零。

沿用进页自动刷新、手动刷新及既有用量回执范围。只有启用、来源为 Registry、ID 精确为 `deepseek-harness`、未配置自定义命令或参数且自身显式配置了 `DEEPSEEK_API_KEY` 的实例参与 ACP 查询。凭据由实例注册表解析，通过无重定向的 Bearer 请求发往 DeepSeek 官方 `/user/balance`。这与其他提供方读取本机登录文件所需的授权无关。余额与去重标识不写入提供方状态缓存，不参与订阅额度和派发。派发侧由 modelpace 把只有余额、没有窗口的回执当作未上报用量。会话详情不显示这类回执。OpenCode 连着工作区时，余额回执仍带出工作区已确认的预算状态，用来解除旧限制。OpenCode 原有的 DeepSeek 备用读取复用同一探测，并以金额展示。其他 ACP 与 OpenCode 读取路径沿用原逻辑。

查询协议见 [DeepSeek 查询余额](https://api-docs.deepseek.com/zh-cn/api/get-user-balance/)。同步上游时重点复核 Web 的 `UsagePage.tsx` 提供方筛选和 OpenCode 的 `driver.ts` 备用查询。重新验证可运行 `vp test run packages/provider-core/src/server/deepseekBalance.cn.test.ts packages/provider-acp-registry/src/server/deepseekBalance.cn.test.ts packages/provider-opencode/src/server/driver.balance.cn.test.ts apps/web/src/components/usage/UsageBalanceCard.cn.browser.test.tsx`。

## 注册表叠加的挂载点与自有文件清单

- 上游唯一改动文件：`packages/provider-acp-registry/src/server/AcpRegistrySupport.ts`（总 diff 12 行：`+8 / -4`，低于 `.fork-guard.json` 阈值 `15`）：
  - 第 52 行：导入 `cnOverlay`（来自 `./supplementalRegistry.cn.ts`）
  - 第 712、716 行：获取 `hostPaths.stateDir`，构造局部 `cn` 叠加函数（`input.registryUrl === undefined` 时启用内置默认清单，保证传入自定义 `registryUrl` 的上游单测隔离）
  - 第 1195、1208 行：包装 `loadRegistry`（覆盖 `inspect` 与 `resolve` 首次读取）
  - 第 1974 行：`search` 消费 `recentRegistry()` 结果时应用 overlay
  - 第 2026 行：`prepare` 消费 `refreshRegistry()` 结果时应用 overlay
  - 第 2310 行：`resolve` 在 `download_failed` 重试刷新时应用 overlay
- 新增自有文件：
  - `packages/provider-acp-registry/src/server/supplementalRegistry.cn.ts`
  - `packages/provider-acp-registry/src/server/supplementalRegistry.cn.test.ts`
  - `fork-notes/acp-registry-overlay.md`

## 外部热更新配置格式与示例

- 路径解析：优先读取环境变量 `T3_CN_ACP_REGISTRY_FILE`（非空去除首尾空白后使用），未设置时读取 `<stateDir>/cn-acp-registry.json`。
- 文件限制：UTF-8 JSON，大小上限 `512 KiB`；文件缺失时静默跳过，按 `(filePath, mtimeMs, size, ino)` 缓存并在修改或删除后立即热生效；格式错误或非法 schema 条目仅记 `Effect.logWarning` 并优雅降级，不阻塞官方列表。
- 字段说明：
  - `agents`（可选数组）：标准 ACP Registry agent 对象数组，逐条通过上游 `AcpRegistryAgent` schema 校验（`npx` 包名须带精确版本号、`website`/`repository`/`icon` 须为 `https://`）。
  - `disabledIds`（可选字符串数组）：停用指定 `id` 的内置默认补充条目（不影响官方条目）。

示例（直接往 `agents` 写入同 `id` 即可覆盖内置默认版本，追加新条目即可热扩展；仅在要彻底隐藏某默认内置项时才放入 `disabledIds`）：

```json
{
  "agents": [
    {
      "id": "deepseek-harness",
      "name": "DeepSeek Harness",
      "version": "0.2.3",
      "description": "DeepSeek official coding agent harness (dsh). Launches via dsh --profile acp.",
      "authors": ["DeepSeek"],
      "license": "MIT",
      "website": "https://github.com/deepseek-ai/deepseek-harness",
      "repository": "https://github.com/deepseek-ai/deepseek-harness",
      "distribution": {
        "npx": {
          "package": "@deepseek-ai/dsh@0.2.3",
          "args": ["--profile", "acp"]
        }
      }
    },
    {
      "id": "my-cn-acp-agent",
      "name": "My CN ACP Agent",
      "version": "1.0.0",
      "description": "Custom domestic ACP coding agent.",
      "distribution": {
        "npx": {
          "package": "@example/my-cn-acp@1.0.0",
          "args": ["--acp"]
        }
      }
    }
  ],
  "disabledIds": []
}
```

## 撤回方式

1. 删除 `packages/provider-acp-registry/src/server/supplementalRegistry.cn.ts`、`packages/provider-acp-registry/src/server/supplementalRegistry.cn.test.ts` 与 `fork-notes/acp-registry-overlay.md`；
2. 还原 `packages/provider-acp-registry/src/server/AcpRegistrySupport.ts` 的 8 处薄接线（`git checkout -- packages/provider-acp-registry/src/server/AcpRegistrySupport.ts`）。
