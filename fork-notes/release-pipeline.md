# 同步、构建与套装发布

fork 的同步上游、本地构建候选、目标验证和 Release 发布的现行做法。源码仓 `jieyuexing/t3code-cn`（主分支 `main`），Release 与 `cn-v` 标签在公开发版仓 `jieyuexing/t3code-cn-build`（打包仓自身），fork 不再有新的 `cn-v` 标签；翻译层已冻结在 `i18n` 分支存档，`main` 不含翻译。

## 同步上游

合并上游 nightly 的流程是 **merge → focused tests → web 与 desktop 构建 → 更新说明**。冲突落在插件宿主挂载点上时按 [plugin-host.md](plugin-host.md)「同步上游时」处理。

Web 的 Tailwind 用了 `source(none)`，只扫 `apps/web/src/index.css` 里列出的 `@source`，漏掉的目录不会让构建报错，只会静默缺样式。同步上游，或在 `packages/` 新增、迁入供 Web 使用且含 Tailwind 类的共享组件时，先核对这些 `@source`，缺了就按需补精确的源目录，再做完整 Web 构建，确认产物 CSS 里有只在该包使用的类；不要放开成全仓扫描。

打包用 `npm run dist:desktop:dmg:arm64:cn`，版本号自动取所基于的上游 nightly；构建时调用上游版本盖章脚本，结束后恢复包清单。本机 macOS 换装最新 DMG 用 `node scripts/install-desktop-dmg-cn.mjs [--dry-run] [--dmg <路径>] [--detached]`（只读挂载、核对 `.candidate.json` SHA-256 与 `arm64`、在退出前先 `ditto` 预复制到 `/Applications` 暂存目录，随后优雅退出并原子替换、失败自动回滚备份、最后重开应用；在 T3 会话内触发时加 `--detached`）。推送并完成同源套装及目标验证后，按「套装发布」使用 `scripts/release-desktop-cn.mjs`。不含 Windows x64 运行包的套装或跨源码候选不能发布。

更新说明从 `git log --no-merges <旧基线>..<目标 tag>` 整理用户能感知的新功能、行为变化和重要修复，按桌面/网页、移动端（需另装商店版才有）、服务端与 Agent 分组，写进合并提交正文并在交付时告诉用户；纯 CI、依赖、测试类提交不列。合并提交标题现行写法是 `merge: 同步上游 <TAG>`（如 `merge: 同步上游 v0.1.12-nightly.20261120.5009`；重整前的旧写法 `merge: 同步上游 nightly <TAG>` 也照常可用）。正文里以「更新说明」开头的一段到 `Co-Authored-By:` 之前就是 Release 正文。`release-desktop-cn.mjs` 不看标题：它沿 `main` 的第一父链，找最近一个父提交含本次 nightly 的合并，取出这一段；找不到这样的合并，或者合并里没有「更新说明」，就拒绝发布。

### 挑拣的未合上游 PR

- **#58219 手机直连上传跟随 2 GB**（fork `c9682ca379`，12-20，用户要经 Tailscale 发超过 50 MB 的视频）：整笔照搬上游头提交 `f1472e58bc`，fork 只多 `withRouteFileUploadBytes` 的 `export` 与两个 `.cn.test.ts`。上游合入后同步若冲突就取上游；上游没导出该函数时，补回 `export` 或删掉 `routeUploadLimit.cn.test.ts`；撤回 `git revert c9682ca379`。
- **#34099 Mac 上显示 Claude 重置卡**（fork `6bd24e9edf`，12-22，用户「搬 #34099」）：整笔照搬上游头提交 `2e55cf26a8`，没有 fork 额外改动；服务端在 macOS 用 `/usr/bin/security` 只读 Claude Code 的钥匙串条目，读不到再退回 `.credentials.json`。上游合入后同步若冲突就取上游；撤回 `git revert 6bd24e9edf`。未验：兑换、自定义 `CLAUDE_CONFIG_DIR` 的真实条目。
- **#64076 安卓发消息后偶发白屏**（12-26）：采用上游提交 `c2bdd38e7c` 的改动，给用户消息折叠框加 `collapsable={false}`，避免裁剪切换时原生视图被合并。上游合入后如有冲突取上游，回退用 `git revert` 撤销本次提交。用户已提供白屏截图，设备日志与实装版本未知，本机未独立复现，修后未装机验证。

## 构建候选

`scripts/build-desktop-cn.mjs` 只构建三种目标：DMG arm64（`npm run dist:desktop:dmg:arm64:cn`，可显式指定 `--output-dir`，已有同名产物拒绝覆盖），以及 Linux x64、Windows x64 CLI archive。不构建 Windows NSIS 安装包。CLI 先 Linux 后 Windows 串行构建（`V` 为当前所基于的 upstream nightly，不带 `v`）：

```sh
node scripts/build-desktop-cn.mjs --platform linux --target archive --arch x64 \
  --official-archive /absolute/download/t3-V-linux-x64.tar.gz \
  --release-metadata /absolute/download/upstream-release.json \
  --sha256sums /absolute/download/SHA256SUMS --output-dir /absolute/output
# Windows 同命令改 --platform win，输入改为 t3-V-win32-x64.zip。
```

CLI 包装内部调用 `scripts/build-cli-cn.mjs`，在同一 nightly 盖章事务中重新构建 web/client 和 fork SEA，再立即调用 `build-cli-archive.ts` 保存该目标，避免下一目标清理 dist-exe。SEA 用同一已校验目标 Node 再封装，将内嵌 main 文件名改为相对路径，避免泄漏本机构建目录；上游 bootstrap 从 SEA 资产加载 CLI 本体及其各 chunk，再封装须按同一 pack 配置重出资产目录；封装配置直接取 `apps/server/vite.config.ts` 的 `pack.exe.seaConfig` 展开，只覆盖 tsdown 自己填的 `main`、`output`、`executable`，不手抄资产与 `execArgv`（12-06 起；此前手抄只放 `binMain.mjs`，上游 #48540 拆 chunk 后 `--version` 报 `ERR_MODULE_NOT_FOUND`，5772、5786 两次 Release 卡在 CLI 冒烟）。SEA 宿主必须等于根 `package.json` 的 `engines.node`（`build-cli-cn.mjs` 读取并比对，不一致即拒绝）。runner 上 DMG 与 publisher 作业不跟 `engines.node`，所用 Node 以 `jieyuexing/t3code-cn-build` 的 `.github/workflows/build.yml` 中 `dmg`、`publish` 作业的 `setup-node` 为准；`archives`、`windows-smoke` 作业按 `engines.node` 设置。设置任务独立 TMPDIR/TMP/TEMP 和构建子进程 home；不链接主树 node_modules 或 .env。

官方模板的校验与复用在 `scripts/cli-official-template-cn.ts`，上游 `build-cli-archive.ts` 只保留参数与调用点。官方模板必须来自精确同版 `pingdotgg/t3code` Release，元数据包含 asset size/digest/URL；同时校验 GitHub digest 和 SHA256SUMS（自身也校验 digest）。先检查本地 tag 是 HEAD 祖先：外置依赖清单和 server manifest（仅忽略临时版本盖章）整文件与 tag 一致，`patches` 同样与 tag 一致，仅当 `patchedDependencies` 中归属唯一、两份锁文件中同一确切版本均为移动端直接依赖且包名不在任一服务端生产闭包时，允许该移动端补丁的内容差异。新增、删除、未登记、未跟踪或归属不明的补丁一律拒绝，`pnpm-lock.yaml` 只比对 `apps/server` 生产依赖闭包（沿 `link:` 递归 workspace 包及 `dependencies`/`optionalDependencies`，不含 `devDependencies`），`pnpm-workspace.yaml` 只比对影响安装结果的键（含 `overrides`、`patchedDependencies`、`packageExtensions` 及被服务端闭包引用的 `catalog`/`catalogs` 项，不比 `permissions`、`minimumReleaseAgeExclude`），差异即拒绝。`native/resource-monitor` 不比（用户 11-23 选“按推荐”）：fork 为整机读数改过它的源码，Linux/Windows 包仍用官方二进制，服务端按握手能力位 `hostSystem`／`hostNetwork` 降级为“监控不支持”；它的官方 tree 仍记进来源。mac DMG 从源码编译，不受影响。解包前检查全部路径与类型，拒绝链接、路径穿越、重复成员和特殊文件。归档内的根目录名由 `archiveRoot` 决定，与 `build-cli-archive.ts` 打包时一致：Linux 为不带版本的 `t3-linux-x64`（上游 #63942 起），Windows 仍带版本。只提取 node_modules 和 resource-monitor，Linux 另取 lib/（libatomic.so.1 与许可证，宿主没有 ldd/dpkg-query），再用 patchelf 给 fork t3 设 RUNPATH `$ORIGIN/lib`，因此 macOS 宿主需要 `brew install patchelf`；官方 t3/client 不进入候选。每个候选旁的 `.provenance.json` 记录来源 hash、复用成员逐文件 hash 和 fork 可执行文件 hash。node-pty 的其他 Windows 架构 vendor 文件与 ffi-rs ia32 sibling 原样保留，并按目录声明验架构；目标加载的二进制必须是 x64。

包装只接受列出的目标/参数，保持 feed-free、失败/信号后的清单恢复与并发修改拒绝。官方闭包复用不是原生依赖自主编译，也不替代目标系统运行验收。构建候选不修改既有 Release。

每件候选旁的 `.candidate.json` 包含版本、精确上游 commit、产物 bytes/hash、目标 OS/arch、包含未跟踪输入和维护脚本的完整源码指纹及 dirty 状态。版本盖章前后指纹必须相同；被忽略的 `.env` 输入拒绝。维护脚本、文档和测试变化也改变指纹；不同 dirty 产物即使 HEAD 相同也不能拼套装。候选可 dirty，发布必须 clean。

## 最终产物目标验证

以下入口只验证候选，不发布；路径均为本任务私有目录，TMPDIR/TMP/TEMP 指任务根：

```sh
# M3：只读挂载自己的 DMG，检查签名、版本、arm64、无更新 feed，卸载自己的挂载点。
node scripts/verify-release-candidate-cn.mjs --audit-dmg \
  --artifact /output/T3-Code-V-arm64.dmg --candidate /output/T3-Code-V-arm64.dmg.candidate.json \
  --output /task/dmg-audit
# 目标 OS/arch：最终 CLI archive 的关闭 monitor、清空环境、版本及有界 HTTP smoke。
node scripts/verify-release-candidate-cn.mjs --smoke-cli \
  --artifact /output/t3-V-linux-x64.tar.gz --candidate /output/t3-V-linux-x64.tar.gz.candidate.json \
  --output /isolated/task/cli-audit
```

CLI 的原上游 `smoke-cli-archive.ts` 保持原合同；发行目标入口额外绑定候选身份、禁用 monitor、保存原始退出/HTTP 回执，serve 启动配对信息不落日志。Windows CLI 改用 win32-x64 ZIP，在 Windows x64 执行；Node 及仓库依赖必须已备妥，不自动安装。以上均不是安装、GUI、provider 或生产切换验收。

取回私有回执后用同一验证入口 `--artifact ... --candidate ... --receipt /run/receipt.json` 重放。检查原件 hash、全部阶段、目标身份、退出/超时条件；不接受任意 `passed:true`。原始主机、IP、路径、PID、home 和回执不进入 Release。

## 套装发布

`scripts/release-desktop-cn.mjs` 是唯一 publisher，Release 发在发版仓 `jieyuexing/t3code-cn-build`。推送 `origin/main` 后，以同一 clean 源码构建要发布的产物并完成各自目标验证。publisher 只强制套装含 **Windows x64 archive**，DMG arm64、Linux x64 archive 对它可选。Release 只由公开仓库 `jieyuexing/t3code-cn-build` 的 `build.yml` 在 GitHub runner 上发布：每次构建 DMG arm64、Linux x64 与 Windows x64 archive 三件，各自在目标系统验证后调用本 publisher。下游跟随依赖这套三件：141 的 `t3-141-update win --release` 取 Windows x64 包，台式机的 `t3-desktop-update --release` 取 Linux x64 包，两者都先核对 SHA256SUMS 与 PROVENANCE.json。本机不上传 Release，runner 不可用时停下报告，不从本机补发；脚本里本机上传的代码路径（非 Actions 分支）已不再使用，去留由每日同步决定。`suite.json` 留任务目录，三件齐全时结构为（只发 Windows 时 artifacts 只留最后一项）：

```json
{
  "schema": 1,
  "version": "V",
  "artifacts": [
    {
      "artifact": "T3-Code-V-arm64.dmg",
      "candidate": "T3-Code-V-arm64.dmg.candidate.json",
      "receipt": "dmg-audit/receipt.json"
    },
    {
      "artifact": "t3-V-linux-x64.tar.gz",
      "candidate": "t3-V-linux-x64.tar.gz.candidate.json",
      "receipt": "linux-audit/receipt.json"
    },
    {
      "artifact": "t3-V-win32-x64.zip",
      "candidate": "t3-V-win32-x64.zip.candidate.json",
      "receipt": "windows-cli-audit/receipt.json"
    }
  ]
}
```

路径相对 suite 文件，也可为绝对私有路径。`V` 换为完整产品版本。先执行：

```sh
node scripts/release-desktop-cn.mjs --suite /task/suite.json --dry-run
# 已发布过同版时，必须由协调者明确选尚未使用的修订 tag；不会自动选择。
node scripts/release-desktop-cn.mjs --suite /task/suite.json --tag cn-vV-r1 --dry-run
```

dry-run 无 GitHub 写入。完整本地预检通过后才查远端：HEAD 必须精确等于当前 fork origin/main，不能以任意远端包含 HEAD 代替（fork 私有后 `ls-remote origin` 要凭据，runner 上由工作流只给 publish 步骤）。fork 的提交在发版仓里不存在，所以 tag 打在发版仓的提交上：新建 draft 时钉死发版仓默认分支当时的 HEAD（40 位 SHA），恢复 draft 时沿用 draft 自己的目标；发版仓已有同名 tag 而没有对应 Release、或 tag 不指向 draft 目标的，一律拒绝。源码身份不看 tag，以 Release 正文标记里的源码提交与 PROVENANCE.json 的 `source.commit` 为准：publish 前后都逐件核对存储 digest，PROVENANCE.json 的 digest 由本地按当前源码算出。默认 tag 是 `cn-vV`，显式修订只接受 `cn-vV-rN`；产品版本和资产名不加 cn/rN。已有已发布 Release 永远不变。发版仓之前的 `cn-vV*`、`zh-vV*` 都发在 fork 上，fork 改私有后匿名取不到；客户端读发布索引时两种前缀仍都认，但发版仓只有 `cn-v`。

获准正式发布时才去掉 `--dry-run`：先建立 draft、上传套装产物和自动生成的 SHA256SUMS/PROVENANCE.json，逐件核对 GitHub 存储 digest/size，完整才 publish。同源码、同套装 draft 可恢复；同名异 hash、额外资产、错误 tag 或另一套源码均拒绝，不删除或覆盖修复。本机路径（已不再使用）经既有 2080 代理，令牌由 `gh auth token` 取出，只经 stdin 配置交给 `/usr/bin/curl` 上传，不进入 argv/env/日志；GitHub Actions 上（`GITHUB_ACTIONS=true`）只接受工作流注入的 `GH_TOKEN`（发版仓自身的 `github.token`，publish 作业 `contents: write`），直连并用 `gh release upload`。公开 provenance 只含必要版本、仓库/commit、源码与产物 hash、目标与检查边界，不上传私有候选清单或回执；口径为 `schema: 2`，`repository` 是 Release 所在的发版仓 `jieyuexing/t3code-cn-build`，`source.repository` 是源码仓 `jieyuexing/t3code-cn`，与 `upstream.repository` 并列（schema 1 是 fork 自发时期，`repository` 指 fork、没有 `source.repository`）。Release 正文末尾的 `t3zh-source` 标记是改名前沿用的草稿恢复标识，保持原样。

定向验证：`vp test run scripts/build-desktop-cn.test.ts scripts/build-cli-archive.test.ts scripts/cli-official-template-cn.test.ts scripts/build-desktop-artifact.test.ts`、`node --test scripts/release-desktop-cn.test.mjs`。严格自包含测试需祖先无 node_modules 的合格隔离 TMP 根，不移动宿主目录来通过。归档来源检查仍可用 `--verify-template-only`；fixture 通过不能替代目标系统运行。

## 安卓公开发版

安卓端以非官方独立应用「J3 Code」公开分发。`scripts/publish-android-apk-cn.mjs` 把每日出包、M3 签名的正式 APK 发到发版仓 `jieyuexing/t3code-cn-build` 的 `android-latest` 预发布。预发布不占桌面端下载用的 `releases/latest`，这条线只增改 `android-latest` 里的资产，不碰 `cn-v*` Release。

客户端固定读 `https://github.com/jieyuexing/t3code-cn-build/releases/download/android-latest/latest.json`，内容为 `{"file":"yuezhan-<versionCode>.apk","versionCode":N,"size":字节数,"sha256":"小写 hex"}`，安装包与清单同目录。

### 发版前核对

任一不符即拒绝且不写远端：

- 出包目录顶层 `latest.json` 指向的文件名以 `-<versionCode>-<源码短提交>.apk` 结尾，且不在 `trial/` 下；
- 包名 `com.t3tools.t3code`，所有语言的应用名称都是「J3 Code」（回滚旧包时也认旧名「月栈」「Yuezhan」；旧的 `T3 Code` 包会被拒），versionCode 与清单一致；
- 非调试包、非测试包，只含 `arm64-v8a`，签名证书是固定的 M3 发版证书（指纹写在脚本里）；
- 包旁有来源记录 `<包名>.apk.source.json`（`{"commit":"完整提交","sha256":"本包摘要"}`），摘要与包一致，提交与文件名里的短提交一致；
- 记录里的提交就是远端 `jieyuexing/t3code-cn` 的 `main` 当前提交（GitHub compare 为 `identical`），落后或超前都拒。APK 上传后、换清单前再核一次。

来源记录由两个出包脚本写：构建前后工作树都干净（含未跟踪且未忽略的文件，不受 `status.showUntrackedFiles` 设置影响；`git status` 失败按不干净处理）且提交没变才写；隔离工作树先 `--unsigned`、M3 再 `--sign-apk` 时，输入 APK 和记录先复制进本次临时目录，按这份副本核对摘要与 `--commit`，之后只签这份副本，再把记录带到签名包；台式机路径的源码副本没有 `.git`，由 M3 上的包装脚本在同步前后核对后补写；M3 侧源码目录自己没有 Git 仓库时（导出目录）不写记录，也不借外层仓库的提交。记录只防误拷试用包和脏树出包，不防人为伪造；被 `.gitignore` 忽略的文件（如 `.env*`）不在检查范围。`main` 在出包后前进了，就用新的 `main` 重新出包。

### 用法

命令默认只预演（本地验包、只读查 GitHub），加 `--execute` 才写。需要本机 Android build-tools、JDK 17（同出包脚本的 `T3CODE_ANDROID_JAVA_HOME`）和已登录的 `gh`；脚本不读取令牌，主机固定 `github.com`，代理沿用当前环境。脚本把副本和下载件放在系统临时目录并在结束时删除，定时任务与手工执行都用 `TMPDIR` 指到总仓临时目录。

```sh
mkdir -p <总仓>/.local/tmp/t3code-cn/apk-release
export TMPDIR=<总仓>/.local/tmp/t3code-cn/apk-release
# 首发成功后接入每日任务，在出包步骤之后调用。同一版已发过时零写入，出包跳过或上轮发版失败时照样调用。
# 本次若只是补做上次中断的清单切换或回滚，新包不会同时发出；要当场发就再调一次。
node scripts/publish-android-apk-cn.mjs --apk-dir <总仓>/.local/build/t3code-cn/apk --execute
# 首发：Release 还不存在，须带人工定稿的公开说明；先不带 --execute 预演。
node scripts/publish-android-apk-cn.mjs --apk-dir <总仓>/.local/build/t3code-cn/apk --notes-file <说明.md> --execute
# 回滚前先暂停每日安卓发版与电脑端 APK 分发，按下文核对备用来源。先不带 --execute 预演。
node scripts/publish-android-apk-cn.mjs --rollback <versionCode> --execute
```

### 回滚时同步处理电脑备用来源

`--rollback` 只改 GitHub。旧客户端直接读电脑的 `latest.json`，J3 Code 在 GitHub 不可用时也会尝试电脑。只撤回 GitHub 上的包，手机仍可能从电脑装到问题版本。

1. 暂停每日安卓发版，停止电脑端 APK 分发，确认问题包的原链接已不可下载。若与其他资源共用服务，先核对停用范围。
2. 预演并确认目标版本，再执行回滚。检查 GitHub 上的 `latest.json` 和目标包，确认撤回的版本已改名。
3. 恢复电脑分发前，核对本地 `latest.json` 的文件名、版本号和实际 APK，确认与安全版本的签名、摘要一致，问题包已移出分发目录。恢复后复查清单和原下载链接。无法确认时保持关闭。
4. 等 `main` 修复并验包后再恢复每日安卓发版。已装问题版本的设备需要更高版本号的修复包。

### 写入顺序

- 首发先建草稿预发布；公开前重新分页列出草稿资产，须恰好是本版 APK 与 `latest.json` 两项且状态、大小、摘要全对，否则保持草稿，脚本不删任何多余文件。中断后原样重跑会续用同一个草稿。
- 平时先传 APK，核对 GitHub 返回的 size 与 sha256，再换清单，所以 APK 传坏时客户端仍读到旧版。
- 回滚先把目标包下载回来按发版标准重验，再传 `rollback.json`（回滚意图）、换清单，最后把更新的包改名为 `withdrawn-yuezhan-<versionCode>.apk`（不删除）。意图传上去之后任一步中断，下一次发版调用都会先把回滚做完。
- 清单无法原子覆盖：先传 `latest.next.json`，核对后删旧 `latest.json` 再改名。这两步之间客户端取不到清单；停在这里时，下一次调用只补做改名就结束（不再复核 `main`，这份清单上传前已核过），新包要再下一次调用才发。

同版同内容零写入；比远端清单旧、或同一 versionCode 内容不同的包一律拒绝：已公开的版本要出更高 versionCode，草稿里的冲突先人工核对。旧版 APK 全部保留。每日任务遇到已撤回的版本直接跳过。单写者使用，不要并发执行。

### 失败与恢复

发版失败不影响 DMG，记下报错。

| 情形                                                                                                            | 远端状态                             | 处理                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 验包、来源记录或 `main` 核对未过                                                                                | 未写                                 | 从干净的最新 `main` 重新出包                                                                                                                                        |
| 上传期间 `main` 前进                                                                                            | 多一个清单未指向的 APK，现用版本不变 | 重新出包；首发草稿因此残留旧版资产时，删掉草稿重跑                                                                                                                  |
| APK 或清单上传中断、超时、HTTP 408，留下半截资产                                                                | 现用清单不变                         | 原样重跑，半截资产会删掉重传；反复超时换网络，或 `env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY node …` 直连再试                                                    |
| APK 传完了但内容不对（“上传后核对不符”“远端已传完的…是不同内容”）                                               | 现用清单不变                         | 重跑不会覆盖它：在 GitHub 删掉该资产再重跑                                                                                                                          |
| `latest.json` 有效，只有临时的 `latest.next.json` 坏了                                                          | 现用清单不变                         | 原样重跑，换清单时脚本自动替换它，不用手删                                                                                                                          |
| `latest.json` 或 `rollback.json` 提示“已上传但不是合格清单”；`latest.json` 缺失时 `latest.next.json` 也这样提示 | 脚本不覆盖不删除                     | 是损坏的正式资产或补做依据：核对后在 GitHub 删掉它再重跑；`latest.json` 与 `latest.next.json` 都没了时脚本无从比较版本，先确认出包目录是最新的，否则用 `--rollback` |
| 删了旧清单、改名没成功                                                                                          | 客户端暂时取不到清单                 | 立即原样重跑（只补改名）；脚本也跑不了时按下方命令把 `latest.next.json` 改名                                                                                        |
| 首发公开那一步失败                                                                                              | 草稿                                 | 带 `--notes-file` 重跑                                                                                                                                              |
| `rollback.json` 没传成功                                                                                        | 未回滚                               | 重跑 `--rollback`                                                                                                                                                   |
| 回滚意图已在、之后中断                                                                                          | 切换期间现用清单可能暂时缺失         | 重跑任一发版命令即补做                                                                                                                                              |
| 补做清单切换或回滚时提示目标 APK“缺失或内容与清单不符”                                                          | 脚本不动（预演同样拒绝）             | 按下方说明核对目标包和残留清单，再选择恢复方式                                                                                                                      |
| 回滚目标下载或验包未过                                                                                          | 未写                                 | 换一个旧版本，或修复后发更高版本                                                                                                                                    |
| 提示“草稿未公开”（多余、缺失、不合格，或同版内容不同的资产）                                                    | 保持草稿                             | 先在 GitHub 人工核对草稿，再删掉冲突的资产或整个草稿，带 `--notes-file` 重跑；只提高 versionCode 不行，旧资产会算多余                                               |
| 提示切换后清单核对不符                                                                                          | 清单状态待查                         | 先按下方命令看 `latest.json` 内容，再重跑                                                                                                                           |
| 提示草稿现状不符、有多个 Release                                                                                | 脚本不动                             | 按下方命令查看后在 GitHub 网页处理                                                                                                                                  |

回滚中断后，若 `latest.json` 缺失，`rollback.json` 和 `latest.next.json` 可能同时留在远端。逐份核对它们指向的 APK 文件名、大小和 SHA-256。若两份都指向同一个坏包，只移除回滚意图仍会触发暂存清单的恢复检查。先保存两份清单，确认哪些指向缺失或损坏的包，再移除对应的无效清单。选择已核验的版本回滚或重新发版，先预演。

手工查看资产和改名：

```sh
export GH_HOST=github.com
gh api "repos/jieyuexing/t3code-cn-build/releases?per_page=100" \
  --jq '.[] | select(.tag_name=="android-latest") | .id, (.assets[] | "\(.id) \(.name) \(.state) \(.size) \(.digest)")'
gh api -X PATCH repos/jieyuexing/t3code-cn-build/releases/assets/<资产 id> -f name=latest.json
# 删掉一个坏资产（不可恢复，先核对 id）
gh api -X DELETE repos/jieyuexing/t3code-cn-build/releases/assets/<资产 id>
```

误撤回的版本按同一命令把 `withdrawn-` 前缀改掉。Release 资产上限 1000 个，不自动清理。

尚未实发验证：约 114 MB 的 APK 经代理上传是否超时、`gh release upload` 向草稿传资产与公开草稿、客户端从 GitHub 下载安装。定向验证（假 GitHub、打桩的出包工具，不代表实发或真实构建）：`node --test scripts/publish-android-apk-cn.test.mjs scripts/build-android-apk-cn.test.mjs`。
