# Antigravity 额度与防串号

fork 不再自带 Antigravity 额度探针，额度读数全部来自上游 [#47750](https://github.com/pingdotgg/t3code/pull/47750) 的 `agy usage --json`（`apps/server/src/provider/antigravityUsageLimits.ts` 的 `makeAntigravityUsageProbe`，CLI ≥1.5.22）。fork 只保留一处防串号的环境变量改动。

## 现行改动

- `apps/server/src/provider/antigravityAuthSupport.ts` 及其测试：Google 账号登录（`oauth-personal`）时给会话进程设 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`，并从继承环境里剥掉同名变量，照上游未合并的 [#41982](https://github.com/pingdotgg/t3code/pull/41982) 改。原因：CLI 1.5.16 起不再因 `SSH_CONNECTION` 改用文件存登录态，只认这个变量（上游 [#41973](https://github.com/pingdotgg/t3code/issues/41973)）；不设时各实例共用系统钥匙串里的同一份登录，多账号会串成同一个号。上游合入等价修复后，同步时直接取上游版本。
- 失败留证：`antigravityUsageFailure.cn.ts` 让上游探针跑在自有 span `AntigravityUsage.read` 里，`usage --json` 非零退出时把退出码和 stderr 尾部（≤2000 字）记成 span 属性 `antigravity.usage.exitCode` / `antigravity.usage.stderr`，进本机 `server.trace.ndjson`。原因：上游只记退出码，且探针是 `refreshUsage` 分叉出的后台 fiber，父 span 早已结束，失败日志在本机 trace 里留不下。上游接线 3 行（import、`annotate`、`withSpan`），冲突取上游重套。
- `AntigravityDriver.ts` 不再包额度层，只剩上下文顾问接线（`promptAdvisor.cn` / `isolatedHelperOptions`），见 [prompt-assistant.md](prompt-assistant.md)。

## 上游探针为什么不串号

上游探针每次把实例的 `antigravity-acp/antigravity-oauth-token` 复制进实例自己的 `usage-home`，以 `HOME=<实例>/usage-home`、只设 `SSH_CONNECTION` 运行 `usage --json`，不设 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`（fork 的剥离名单让继承来的同名变量也进不去）。CLI 的 `usage` 子命令当前只从 `$HOME` 下的 token 文件取登录，不回退钥匙串，所以两个实例各读各的号。

- 若以后 CLI 改成钥匙串登录（或升级后读数疑似串号），复查方法：用受管 CLI 在空 `HOME`（只设 `SSH_CONNECTION`）下跑 `usage --json`，仍报“请先登录”即不回退钥匙串、不串号；能读出额度则说明回退了钥匙串，需要给上游探针环境补 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`。

## 已知局限

- 刷新节奏随上游：健康检查与回合事件时读，5 分钟节流，失败保留旧读数，不会因读数过旧标为不可用。
- 上游窗口 label 用 CLI 组名（如 `Gemini Models · Weekly`），不带 `modelScope`。`packages/shared/src/usageLimitsApiEstimate.cn.ts` 的满额折合美元：多号仍按 `multiAccount` 不出；单号时也因 `unknownScope` 不再出（旧 `.cn` 带 `modelScope` 时能出）。窗口 `id`（`gemini-5h`、`3p-weekly` 等）不变，按 `id` 前缀分池的用满判定与 modelpace 分组不受影响。
- 旧版 `.cn` 探针留下的 `<实例>/t3-usage-home` 目录不再使用，不自动清理。
