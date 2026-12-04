#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const DEFAULT_ROOT = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_APPLICATIONS_DIR = "/Applications";

function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  const fd = NodeFS.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = NodeFS.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    NodeFS.closeSync(fd);
  }
  return hash.digest("hex");
}

/** Picks the explicit `--dmg` or the newest arm64 DMG inside `<root>/release`. */
export function resolveDmgPath(root, explicitDmg) {
  if (explicitDmg) {
    const resolved = NodePath.resolve(explicitDmg);
    if (!NodeFS.existsSync(resolved)) {
      throw new Error(`找不到 DMG 文件：${resolved}`);
    }
    return resolved;
  }
  const releaseDir = NodePath.join(root, "release");
  if (!NodeFS.existsSync(releaseDir)) {
    throw new Error(`发布目录不存在：${releaseDir}`);
  }
  const candidates = NodeFS.readdirSync(releaseDir)
    .filter((name) => /^T3-Code-.*-arm64\.dmg$/.test(name))
    .map((name) => {
      const fullPath = NodePath.join(releaseDir, name);
      return { fullPath, mtimeMs: NodeFS.statSync(fullPath).mtimeMs };
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
  if (candidates.length === 0) {
    throw new Error(`在 ${releaseDir} 中未找到 T3-Code-*-arm64.dmg`);
  }
  return candidates[0].fullPath;
}

/** Verifies DMG against its adjacent `.candidate.json` when present. */
export function verifyCandidateDigest(dmgPath, actualSha256 = sha256File(dmgPath)) {
  const candidatePath = `${dmgPath}.candidate.json`;
  if (!NodeFS.existsSync(candidatePath)) {
    return { candidatePath: null, head: null, version: null, sha256: actualSha256 };
  }
  const candidate = JSON.parse(NodeFS.readFileSync(candidatePath, "utf8"));
  if (typeof candidate.sha256 === "string" && candidate.sha256 !== actualSha256) {
    throw new Error(`DMG SHA-256 校验失败：期望 ${candidate.sha256}，实际 ${actualSha256}`);
  }
  return {
    candidatePath,
    head: typeof candidate?.source?.head === "string" ? candidate.source.head : null,
    version: typeof candidate?.version === "string" ? candidate.version : null,
    sha256: actualSha256,
  };
}

/**
 * Atomically swaps `stagedPath` into `targetPath` with rollback if the move fails.
 * Cleans up the backup only after the replacement succeeds.
 */
export function atomicSwapApp(input) {
  const { stagedPath, targetPath, backupPath, fs = NodeFS } = input;
  if (!fs.existsSync(stagedPath)) {
    throw new Error(`暂存应用不存在：${stagedPath}`);
  }
  const hadExisting = fs.existsSync(targetPath);
  if (hadExisting) {
    if (fs.existsSync(backupPath)) {
      fs.rmSync(backupPath, { recursive: true, force: true });
    }
    fs.renameSync(targetPath, backupPath);
  }
  try {
    fs.renameSync(stagedPath, targetPath);
  } catch (error) {
    if (hadExisting && fs.existsSync(backupPath) && !fs.existsSync(targetPath)) {
      fs.renameSync(backupPath, targetPath);
    }
    throw error;
  }
  if (hadExisting && fs.existsSync(backupPath)) {
    fs.rmSync(backupPath, { recursive: true, force: true });
  }
}

/** Finds running PIDs whose executable path lives inside `targetAppPath/Contents/MacOS/`. */
export function findAppPids(targetAppPath, psOutput) {
  const prefix = `${targetAppPath}/Contents/MacOS/`;
  const pids = [];
  for (const rawLine of psOutput.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1], 10);
    const command = match[2];
    if (Number.isInteger(pid) && pid > 0 && command.startsWith(prefix)) {
      pids.push(pid);
    }
  }
  return pids;
}

function readAppMetadata(appPath) {
  const plistPath = NodePath.join(appPath, "Contents", "Info.plist");
  if (!NodeFS.existsSync(plistPath)) {
    throw new Error(`缺少 Info.plist：${plistPath}`);
  }
  const jsonText = NodeChildProcess.execFileSync(
    "/usr/bin/plutil",
    ["-convert", "json", "-o", "-", plistPath],
    { encoding: "utf8" },
  );
  const plist = JSON.parse(jsonText);
  const bundleId = plist.CFBundleIdentifier;
  const version = plist.CFBundleShortVersionString;
  const executable = plist.CFBundleExecutable;
  if (typeof bundleId !== "string" || typeof executable !== "string") {
    throw new Error(`Info.plist 缺少关键字段：${plistPath}`);
  }
  const binaryPath = NodePath.join(appPath, "Contents", "MacOS", executable);
  const archs = NodeChildProcess.execFileSync("/usr/bin/lipo", ["-archs", binaryPath], {
    encoding: "utf8",
  }).trim();
  if (!archs.split(/\s+/).includes("arm64")) {
    throw new Error(`应用二进制不含 arm64 架构：${archs}`);
  }
  return { bundleId, version: typeof version === "string" ? version : "unknown", archs };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listCurrentAppPids(targetAppPath) {
  const output = NodeChildProcess.execFileSync("/bin/ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
  });
  return findAppPids(targetAppPath, output);
}

async function quitAppGracefully(bundleId, targetAppPath, log) {
  if (listCurrentAppPids(targetAppPath).length === 0) {
    log("目标应用未在运行，跳过退出步骤。");
    return;
  }
  log(`请求优雅退出 ${bundleId}...`);
  NodeChildProcess.spawnSync(
    "/usr/bin/osascript",
    ["-e", `tell application id "${bundleId}" to quit`],
    { encoding: "utf8", timeout: 10_000 },
  );
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (listCurrentAppPids(targetAppPath).length === 0) {
      log("应用已优雅退出。");
      return;
    }
    await sleep(300);
  }
  const remaining = listCurrentAppPids(targetAppPath);
  if (remaining.length > 0) {
    log(`优雅退出超时，向精确匹配进程发送 SIGTERM：${remaining.join(", ")}`);
    for (const pid of remaining) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    const termDeadline = Date.now() + 5_000;
    while (Date.now() < termDeadline) {
      if (listCurrentAppPids(targetAppPath).length === 0) break;
      await sleep(250);
    }
  }
  const stuck = listCurrentAppPids(targetAppPath);
  if (stuck.length > 0) {
    throw new Error(`应用进程未退出，已中止替换以保护现场：${stuck.join(", ")}`);
  }
}

function stageFromDmg(dmgPath, applicationsDir, dryRun, log) {
  const mountRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-dmg-mount-"));
  let attached = false;
  try {
    log(`只读挂载 DMG：${dmgPath}`);
    NodeChildProcess.execFileSync(
      "/usr/bin/hdiutil",
      ["attach", "-readonly", "-nobrowse", "-mountpoint", mountRoot, dmgPath],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    attached = true;
    const appEntries = NodeFS.readdirSync(mountRoot).filter((name) => name.endsWith(".app"));
    if (appEntries.length !== 1) {
      throw new Error(`DMG 内期望恰好 1 个 .app，实际找到：${appEntries.join(", ") || "无"}`);
    }
    const appName = appEntries[0];
    const mountedAppPath = NodePath.join(mountRoot, appName);
    const metadata = readAppMetadata(mountedAppPath);
    const targetAppPath = NodePath.join(applicationsDir, appName);
    if (dryRun) {
      return { appName, targetAppPath, stagedPath: null, metadata };
    }
    const stagedPath = NodePath.join(applicationsDir, `.${appName}.staging.${process.pid}`);
    if (NodeFS.existsSync(stagedPath)) {
      NodeFS.rmSync(stagedPath, { recursive: true, force: true });
    }
    log(`预复制应用到暂存目录（不影响正在运行的 T3）：${stagedPath}`);
    NodeChildProcess.execFileSync("/usr/bin/ditto", [mountedAppPath, stagedPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { appName, targetAppPath, stagedPath, metadata };
  } finally {
    if (attached) {
      NodeChildProcess.spawnSync("/usr/bin/hdiutil", ["detach", mountRoot], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    NodeFS.rmSync(mountRoot, { recursive: true, force: true });
  }
}

async function performSwap(input, log) {
  const { stagedPath, targetAppPath, bundleId, delayMs, relaunch } = input;
  if (delayMs > 0) {
    log(`等待 ${delayMs}ms 后执行退出与原子替换...`);
    await sleep(delayMs);
  }
  await quitAppGracefully(bundleId, targetAppPath, log);
  const backupPath = `${NodePath.dirname(targetAppPath)}/.${NodePath.basename(targetAppPath)}.backup.${Date.now()}`;
  log(`原子替换 ${targetAppPath}...`);
  atomicSwapApp({ stagedPath, targetPath: targetAppPath, backupPath });
  NodeChildProcess.spawnSync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", targetAppPath], {
    stdio: "ignore",
  });
  log(`替换完成：${targetAppPath}`);
  if (relaunch) {
    log(`重新启动 ${targetAppPath}...`);
    NodeChildProcess.execFileSync("/usr/bin/open", ["-a", targetAppPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    log("已触发重新启动。");
  }
}

async function main() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone Node CLI script outside Effect runtime
  if (NodeOS.platform() !== "darwin") {
    throw new Error("本安装脚本仅支持 macOS。");
  }
  const { values } = NodeUtil.parseArgs({
    options: {
      dmg: { type: "string" },
      "applications-dir": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      detached: { type: "boolean", default: false },
      "delay-ms": { type: "string" },
      "no-relaunch": { type: "boolean", default: false },
      log: { type: "string" },
      "swap-staged": { type: "string" },
      "swap-target": { type: "string" },
      "swap-bundle-id": { type: "string" },
    },
  });

  const delayMs =
    values["delay-ms"] !== undefined
      ? Number.parseInt(values["delay-ms"], 10)
      : values.detached
        ? 3000
        : 0;
  if (!Number.isInteger(delayMs) || delayMs < 0) {
    throw new Error(`无效的 --delay-ms：${values["delay-ms"]}`);
  }
  const log = (message) => {
    const line = `[install-dmg ${new Date().toISOString()}] ${message}`;
    process.stdout.write(`${line}\n`);
  };

  if (values["swap-staged"]) {
    if (!values["swap-target"] || !values["swap-bundle-id"]) {
      throw new Error("--swap-staged 必须同时提供 --swap-target 与 --swap-bundle-id");
    }
    await performSwap(
      {
        stagedPath: values["swap-staged"],
        targetAppPath: values["swap-target"],
        bundleId: values["swap-bundle-id"],
        delayMs,
        relaunch: !values["no-relaunch"],
      },
      log,
    );
    return;
  }

  const dmgPath = resolveDmgPath(DEFAULT_ROOT, values.dmg);
  const digest = verifyCandidateDigest(dmgPath);
  const applicationsDir = NodePath.resolve(values["applications-dir"] ?? DEFAULT_APPLICATIONS_DIR);
  const staged = stageFromDmg(dmgPath, applicationsDir, values["dry-run"], log);

  if (values["dry-run"]) {
    log(
      JSON.stringify(
        {
          dryRun: true,
          dmgPath,
          sha256: digest.sha256,
          head: digest.head,
          version: staged.metadata.version,
          bundleId: staged.metadata.bundleId,
          archs: staged.metadata.archs,
          targetAppPath: staged.targetAppPath,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (values.detached) {
    const logPath = values.log
      ? NodePath.resolve(values.log)
      : NodePath.join(NodeOS.tmpdir(), `t3code-install-dmg-${Date.now()}.log`);
    NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
    const logFd = NodeFS.openSync(logPath, "a");
    const args = [
      NodeURL.fileURLToPath(import.meta.url),
      "--swap-staged",
      staged.stagedPath,
      "--swap-target",
      staged.targetAppPath,
      "--swap-bundle-id",
      staged.metadata.bundleId,
      "--delay-ms",
      String(delayMs),
      ...(values["no-relaunch"] ? ["--no-relaunch"] : []),
    ];
    const child = NodeChildProcess.spawn(process.execPath, args, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    child.unref();
    NodeFS.closeSync(logFd);
    log(
      `已预复制并后台拉起替换进程（PID ${child.pid}，${delayMs}ms 后自动退出并重开 ${staged.appName}，日志：${logPath}）。`,
    );
    return;
  }

  await performSwap(
    {
      stagedPath: staged.stagedPath,
      targetAppPath: staged.targetAppPath,
      bundleId: staged.metadata.bundleId,
      delayMs,
      relaunch: !values["no-relaunch"],
    },
    log,
  );
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((error) => {
    process.stderr.write(
      `[install-dmg] 失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
