#!/usr/bin/env node
// iOS 自用包的自建热更新。用法、部署与边界见 fork-notes/ios-ota.md。

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const REPO = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const UPSTREAM_UPDATES_HOST = "u.expo.dev";
export const KEEP_RELEASES = 3;

const run = (command, args, options = {}) =>
  NodeChildProcess.execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "inherit"],
    ...options,
  });

// 子命令的进度走 stderr，stdout 只留结果给脚本读取。
const PROGRESS = ["ignore", 2, 2];

const readJson = (path, fallback) =>
  NodeFS.existsSync(path) ? JSON.parse(NodeFS.readFileSync(path, "utf8")) : fallback;

// 同目录改名是原子的，发布中途断掉只会留下 .tmp 文件。
function writeAtomic(path, data) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(`${path}.tmp`, data);
  NodeFS.renameSync(`${path}.tmp`, path);
}

/** 构建与发布共用的那部分环境变量；密钥类名字不落盘。 */
export function buildEnvironment(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        /^(?:(?:APP_VARIANT|MOBILE_VERSION_POLICY|NODE_ENV|CI|LANG|PATH)$|T3CODE_|EXPO_)/.test(
          name,
        ) &&
        !/TOKEN|SECRET|PASSWORD/.test(name) &&
        name !== "EXPO_UPDATES_FINGERPRINT_OVERRIDE",
    ),
  );
}

function requireSelfHosted(env) {
  const url = env.T3CODE_MOBILE_UPDATES_URL;
  if (!url || new URL(url).host === UPSTREAM_UPDATES_HOST) {
    throw new Error("T3CODE_MOBILE_UPDATES_URL 必须指向自建更新服务。");
  }
  if (env.MOBILE_VERSION_POLICY !== "fingerprint" || env.T3CODE_MOBILE_UPDATES_ENABLED === "0") {
    throw new Error("需要 MOBILE_VERSION_POLICY=fingerprint，且不能关掉更新。");
  }
  return url;
}

/** 导出一个干净提交、装依赖、打配置补丁，返回原生指纹。出 IPA 与发热更新都走这一步。 */
function stageSource({ commit, dir, patches, env }) {
  requireSelfHosted(env);
  NodeFS.mkdirSync(dir, { recursive: true });
  if (NodeFS.readdirSync(dir).length > 0) throw new Error(`导出目录不是空的：${dir}`);
  const archive = `${dir}.tar`;
  run("git", ["-C", REPO, "archive", `--output=${archive}`, commit]);
  run("tar", ["-xf", archive, "-C", dir]);
  NodeFS.rmSync(archive);
  // 带着 NODE_ENV=production 时 pnpm 会跳过 devDependencies。
  const { NODE_ENV: _, ...installEnv } = env;
  run(
    "pnpm",
    [
      "--filter",
      "@t3tools/mobile...",
      "install",
      "--frozen-lockfile",
      "--prefer-offline",
      "--package-import-method=clone-or-copy",
    ],
    { cwd: dir, env: { ...installEnv, npm_config_userconfig: "/dev/null" }, stdio: PROGRESS },
  );
  for (const patch of patches) run("patch", ["-p1", "-i", NodePath.resolve(patch)], { cwd: dir });
  const resolved = run(
    "./node_modules/.bin/expo-updates",
    ["runtimeversion:resolve", "--platform", "ios", "--workflow", "managed"],
    { cwd: NodePath.join(dir, "apps/mobile"), env },
  );
  return JSON.parse(resolved).runtimeVersion;
}

function exportApp({ dir, env }) {
  const cwd = NodePath.join(dir, "apps/mobile");
  const expo = "./node_modules/.bin/expo";
  run(expo, ["export", "--platform", "ios", "--output-dir", "dist"], {
    cwd,
    env,
    stdio: PROGRESS,
  });
  const dist = NodePath.join(cwd, "dist");
  const files = readJson(NodePath.join(dist, "metadata.json")).fileMetadata.ios;
  return {
    bundle: NodePath.join(dist, files.bundle),
    assets: files.assets.map(({ path, ext }) => ({ file: NodePath.join(dist, path), ext })),
    expoClient: JSON.parse(run(expo, ["config", "--type", "public", "--json"], { cwd, env })),
  };
}

function readIpa(ipa) {
  const entry = (name) =>
    run("unzip", ["-p", ipa, `Payload/*.app/${name}`], { encoding: "buffer" });
  const plist = run("plutil", ["-convert", "json", "-o", "-", "-"], { input: entry("Expo.plist") });
  return {
    fingerprint: entry("EXUpdates.bundle/fingerprint").toString("utf8").trim(),
    plist: JSON.parse(plist),
  };
}

function cleanHead() {
  if (run("git", ["-C", REPO, "status", "--porcelain"]).trim() !== "") {
    throw new Error("工作树有未提交改动，先提交再发布。");
  }
  return run("git", ["-C", REPO, "rev-parse", "HEAD"]).trim();
}

const realDeps = { stage: stageSource, exportApp, readIpa, cleanHead };

const runtimeDir = (target) => NodePath.join(target.root, "ota/ios", target.fingerprint);
const targetPath = (state) => NodePath.join(state, "target.json");

function readTarget(state) {
  const target = readJson(targetPath(state));
  if (!target) throw new Error(`还没有登记过 IPA（缺 ${targetPath(state)}），先运行 register。`);
  return target;
}

const readLive = (target) => readJson(NodePath.join(runtimeDir(target), "manifest.json"));

/** 历史里多出的没上线版本（在切清单前后被中断）按线上清单记的提交截掉。 */
function readHistory(target) {
  const history = readJson(NodePath.join(runtimeDir(target), "history.json"), []);
  const live = readLive(target);
  if (!live) return history.slice(0, 1);
  const index = history.findLastIndex((release) => release.commit === live.metadata.commit);
  if (index < 0) {
    throw new Error(
      `线上清单和发布历史对不上，什么都没改。先查 ${runtimeDir(target)} 下的 manifest.json 与 history.json；要从头来，移走这个指纹目录和状态目录里的 target.json 后重新登记。`,
    );
  }
  return history.slice(0, index + 1);
}

const digest = (data) => NodeCrypto.createHash("sha256").update(data).digest("base64url");

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function describeLock(path) {
  let holder;
  try {
    holder = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch {
    holder = null; // 写到一半被强行结束
  }
  if (holder && isRunning(holder.pid)) {
    return `另一个 ${holder.command} 正在进行（进程 ${holder.pid}，开始于 ${holder.startedAt}），等它结束再试。如果那个进程不是本脚本，删掉 ${path}`;
  }
  return `上次的 ${holder?.command ?? "操作"}没有正常结束，留下了锁。确认没有登记、发布或回退在跑后删掉 ${path} 再重试；线上版本用 status 看。`;
}

/** 同一状态目录的登记、发布、回退一次只跑一个。 */
function withLock(state, command, use) {
  const path = NodePath.resolve(state, "lock");
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const holder = { pid: process.pid, command, startedAt: new Date().toISOString() };
  try {
    NodeFS.writeFileSync(path, JSON.stringify(holder), { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(describeLock(path), { cause: error });
  }
  try {
    return use();
  } finally {
    NodeFS.rmSync(path, { force: true });
  }
}

function storeAsset(target, file, extension) {
  const data = NodeFS.readFileSync(file);
  const key = NodeCrypto.createHash("md5").update(data).digest("hex");
  const name = `${key}.${extension}`;
  const stored = NodePath.join(runtimeDir(target), "assets", name);
  // 同名文件已存在也重写，损坏的副本随之修好。
  writeAtomic(stored, data);
  return {
    key,
    hash: digest(data),
    fileExtension: `.${extension}`,
    url: `ios/${target.fingerprint}/assets/${name}`,
  };
}

function storeRelease(target, commit, output) {
  return {
    commit,
    launchAsset: {
      ...storeAsset(target, output.bundle, "bundle"),
      contentType: "application/javascript",
    },
    assets: output.assets.map(({ file, ext }) => storeAsset(target, file, ext)),
    expoClient: output.expoClient,
  };
}

/** 客户端只接收比当前更新的清单，所以回退也要换新 ID 和更晚的时间。 */
export function createManifest(release, runtimeVersion, previousCreatedAt, now) {
  const createdAt = Math.max(now, previousCreatedAt ? Date.parse(previousCreatedAt) + 1000 : 0);
  return {
    id: NodeCrypto.randomUUID(),
    createdAt: new Date(createdAt).toISOString(),
    runtimeVersion,
    launchAsset: release.launchAsset,
    assets: release.assets,
    metadata: { commit: release.commit },
    extra: { expoClient: release.expoClient },
  };
}

function writeHistory(target, history) {
  writeAtomic(NodePath.join(runtimeDir(target), "history.json"), JSON.stringify(history));
}

function verifyAssets(target, release) {
  for (const asset of [release.launchAsset, ...release.assets]) {
    const file = NodePath.join(runtimeDir(target), "assets", NodePath.basename(asset.url));
    if (!NodeFS.existsSync(file) || digest(NodeFS.readFileSync(file)) !== asset.hash) {
      throw new Error(
        `资源缺失或损坏，线上没有切换：${file}。可改用 publish 发一个还原改动的提交。`,
      );
    }
  }
}

// 中断恢复靠一条规则：历史里始终有线上那一版。所以发布先写历史再切清单，回退先切清单再写历史。
function activate(target, history, { rollingBack = false } = {}) {
  verifyAssets(target, history.at(-1));
  const manifestPath = NodePath.join(runtimeDir(target), "manifest.json");
  const manifest = createManifest(
    history.at(-1),
    target.fingerprint,
    readLive(target)?.createdAt,
    Date.now(),
  );
  const switchLive = () => writeAtomic(manifestPath, JSON.stringify(manifest));
  const newest = history.slice(-KEEP_RELEASES);
  if (rollingBack) {
    switchLive();
    writeHistory(target, newest);
  } else {
    // 清单切过去之后才丢最早的版本：切换失败时它还得能回退到。
    writeHistory(target, history);
    switchLive();
    writeHistory(target, newest);
  }
  const kept = new Set(
    newest.flatMap((release) =>
      [release.launchAsset, ...release.assets].map((asset) => NodePath.basename(asset.url)),
    ),
  );
  const assets = NodePath.join(runtimeDir(target), "assets");
  for (const name of NodeFS.readdirSync(assets)) {
    if (!kept.has(name)) NodeFS.rmSync(NodePath.join(assets, name));
  }
  return manifest;
}

/** 在状态目录下的临时目录里导出并核对指纹，用完删掉。 */
function withStage(state, deps, { commit, patches, env, expected }, use) {
  NodeFS.mkdirSync(state, { recursive: true });
  const work = NodeFS.mkdtempSync(NodePath.join(NodePath.resolve(state), "work-"));
  try {
    const dir = NodePath.join(work, "source");
    const stageEnv = { ...env, HOME: process.env.HOME, TMPDIR: work };
    const fingerprint = deps.stage({ commit, dir, patches, env: stageEnv });
    if (fingerprint !== expected) {
      throw new Error(
        `原生部分变了（提交 ${commit.slice(0, 11)} 的指纹 ${fingerprint}，IPA 是 ${expected}），不能发热更新，要出新 IPA。`,
      );
    }
    return use(deps.exportApp({ dir, env: stageEnv }));
  } finally {
    NodeFS.rmSync(work, { recursive: true, force: true });
  }
}

/** 装了新 IPA 后登记一次：记下它的指纹与构建环境，并把同一提交存为回退的底版。 */
export function register({ state, root, ipa, commit, patches = [], env }, deps = realDeps) {
  const url = requireSelfHosted(env);
  const head = deps.cleanHead();
  const { fingerprint, plist } = deps.readIpa(ipa);
  if (plist.EXUpdatesEnabled !== true || plist.EXUpdatesURL !== url) {
    throw new Error("IPA 里的更新开关或地址与当前环境不一致。");
  }
  return withLock(state, "register", () => {
    const target = {
      fingerprint,
      commit: commit ?? head,
      root: NodePath.resolve(root),
      env: buildEnvironment(env),
    };
    // 重新登记会把发过的版本压成一个底版，所以只有没做完的首次登记可以重跑。
    if (
      readJson(targetPath(state))?.fingerprint === fingerprint ||
      NodeFS.existsSync(NodePath.join(runtimeDir(target), "manifest.json"))
    ) {
      throw new Error(`指纹 ${fingerprint} 已经登记过，什么都没改。发更新直接用 publish。`);
    }
    // 补丁复制进状态目录，构建脚本所在的临时目录删掉后仍能发布；按指纹分开放，
    // 新登记失败不会改到旧登记在用的那份。
    target.patches = patches.map((patch) => {
      const copy = NodePath.resolve(state, "patches", fingerprint, NodePath.basename(patch));
      writeAtomic(copy, NodeFS.readFileSync(patch));
      return copy;
    });
    withStage(state, deps, { ...target, expected: fingerprint }, (output) => {
      writeHistory(target, [storeRelease(target, target.commit, output)]);
    });
    writeAtomic(targetPath(state), `${JSON.stringify(target, null, 2)}\n`);
    return target;
  });
}

export function publish({ state, commit, dryRun = false }, deps = realDeps) {
  return withLock(state, "publish", () => {
    const target = readTarget(state);
    const head = deps.cleanHead();
    const selected = commit ?? head;
    // 没有线上清单时即使是底版同一提交也要发。
    if (!dryRun && readLive(target) && readHistory(target).at(-1).commit === selected) {
      return { unchanged: true, commit: selected, message: "线上就是这个提交，什么都没做。" };
    }
    const options = { ...target, commit: selected, expected: target.fingerprint };
    return withStage(state, deps, options, (output) => {
      if (dryRun) return { dryRun, commit: selected, assets: output.assets.length };
      const release = storeRelease(target, selected, output);
      const manifest = activate(target, [...readHistory(target), release]);
      return { commit: selected, id: manifest.id, createdAt: manifest.createdAt };
    });
  });
}

export function rollback({ state, dryRun = false }) {
  return withLock(state, "rollback", () => {
    const target = readTarget(state);
    const history = readHistory(target);
    if (history.length < 2) throw new Error("没有更早的版本可以回退。");
    const [from, to] = [history.at(-1).commit, history.at(-2).commit];
    if (dryRun) {
      verifyAssets(target, history.at(-2));
      return { dryRun, from, to };
    }
    const manifest = activate(target, history.slice(0, -1), { rollingBack: true });
    return { from, to, id: manifest.id, createdAt: manifest.createdAt };
  });
}

export function status({ state }) {
  const target = readTarget(state);
  const live = readLive(target);
  return {
    fingerprint: target.fingerprint,
    ipaCommit: target.commit,
    releases: readHistory(target).map((release) => release.commit),
    live: live ? { id: live.id, createdAt: live.createdAt } : null,
  };
}

function main() {
  const { values, positionals } = NodeUtil.parseArgs({
    allowPositionals: true,
    options: {
      state: { type: "string" },
      root: { type: "string" },
      ipa: { type: "string" },
      dir: { type: "string" },
      commit: { type: "string" },
      patch: { type: "string", multiple: true },
      "dry-run": { type: "boolean" },
    },
  });
  const [command] = positionals;
  const need = (name) => {
    if (!values[name]) throw new Error(`${command} 需要 --${name}`);
    return values[name];
  };
  const commit = values.commit
    ? run("git", ["-C", REPO, "rev-parse", "--verify", `${values.commit}^{commit}`]).trim()
    : undefined;
  const dryRun = values["dry-run"] === true;
  const commands = {
    // 构建脚本用：导出源码并打印指纹。
    stage: () =>
      stageSource({
        commit: commit ?? cleanHead(),
        dir: NodePath.resolve(need("dir")),
        patches: values.patch ?? [],
        env: process.env,
      }),
    register: () =>
      register({
        state: need("state"),
        root: need("root"),
        ipa: need("ipa"),
        commit,
        patches: values.patch,
        env: process.env,
      }),
    publish: () => publish({ state: need("state"), commit, dryRun }),
    rollback: () => rollback({ state: need("state"), dryRun }),
    status: () => status({ state: need("state") }),
  };
  if (!Object.hasOwn(commands, command)) {
    throw new Error("用法：ios-ota-cn.mjs stage|register|publish|rollback|status");
  }
  const result = commands[command]();
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
