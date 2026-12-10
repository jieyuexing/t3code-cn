#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const lockPath = NodePath.join(
  root,
  "apps/desktop/resources/browser-extensions/x-native-translator.lock.json",
);
const targetDir =
  process.env.T3CODE_CN_BROWSER_SCRIPTS_DIR?.trim() ||
  NodePath.join(NodeOS.homedir(), ".local", "share", "t3code-cn", "browser-scripts");
const backupDir = NodePath.join(targetDir, ".backups");
const xTargetFile = NodePath.join(targetDir, "x-native-translator.user.js");
const kissTargetFile = NodePath.join(targetDir, "kiss-translator-haken.user.js");
const MAX_BACKUPS = 5;

function sha256(buf) {
  return NodeCrypto.createHash("sha256").update(buf).digest("hex");
}

function readLock() {
  const lock = JSON.parse(NodeFS.readFileSync(lockPath, "utf8"));
  if (
    typeof lock.version !== "string" ||
    typeof lock.commit !== "string" ||
    typeof lock.rawUrl !== "string" ||
    typeof lock.pinnedSha256 !== "string"
  ) {
    throw new Error(`Invalid lockfile: ${lockPath}`);
  }
  return lock;
}

function stripUpdateHeaders(source) {
  return source.replace(/^\/\/ @(?:updateURL|downloadURL)[ \t]+.*\r?\n/gm, "");
}

function atomicWrite(destPath, content) {
  NodeFS.mkdirSync(NodePath.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp.${process.pid}`;
  NodeFS.writeFileSync(tmpPath, content, "utf8");
  NodeFS.renameSync(tmpPath, destPath);
}

function listXBackups() {
  if (!NodeFS.existsSync(backupDir)) return [];
  return NodeFS.readdirSync(backupDir)
    .filter((name) => /^x-native-translator\..+\.user\.js$/.test(name))
    .sort()
    .reverse();
}

function inspectInstalled(filePath) {
  if (!NodeFS.existsSync(filePath)) return { installed: false };
  const text = NodeFS.readFileSync(filePath, "utf8");
  return {
    installed: true,
    bytes: Buffer.byteLength(text, "utf8"),
    sha256: sha256(Buffer.from(text, "utf8")),
    hasAutoUpdateHeaders: /^\/\/ @(?:updateURL|downloadURL)\b/m.test(text),
  };
}

function showStatus() {
  const lock = readLock();
  const xState = inspectInstalled(xTargetFile);
  const kissState = inspectInstalled(kissTargetFile);
  console.log(
    JSON.stringify(
      {
        targetDir,
        xNativeTranslator: {
          ...xState,
          lockedVersion: lock.version,
          lockedCommit: lock.commit,
          matchesLock: xState.installed && xState.sha256 === lock.pinnedSha256,
          backups: listXBackups(),
        },
        kissTranslatorHaken: kissState,
      },
      null,
      2,
    ),
  );
}

function checkUpstream() {
  const lock = readLock();
  const output = NodeChildProcess.execFileSync(
    "git",
    ["ls-remote", `${lock.repository}.git`, "refs/heads/main"],
    { encoding: "utf8" },
  ).trim();
  const latestSha = output.split(/\s+/)[0] ?? "";
  if (!/^[0-9a-f]{40}$/i.test(latestSha)) {
    throw new Error(`Unexpected git ls-remote output: ${output}`);
  }
  const upToDate = latestSha === lock.commit;
  console.log(
    JSON.stringify(
      {
        repository: lock.repository,
        lockedCommit: lock.commit,
        latestCommit: latestSha,
        upToDate,
        compareUrl: upToDate ? null : `${lock.repository}/compare/${lock.commit}...${latestSha}`,
      },
      null,
      2,
    ),
  );
}

async function applyLock() {
  const lock = readLock();
  if (NodeFS.existsSync(xTargetFile)) {
    const existingHash = sha256(NodeFS.readFileSync(xTargetFile));
    if (existingHash === lock.pinnedSha256) {
      console.log(
        `[browser-scripts] x-native-translator already matches lock (${lock.version}, ${lock.pinnedSha256.slice(0, 12)})`,
      );
      return;
    }
  }

  console.log(`[browser-scripts] fetching ${lock.rawUrl}`);
  const res = await fetch(lock.rawUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${lock.rawUrl} (${res.status})`);
  }
  const sanitized = stripUpdateHeaders(await res.text());
  const actualHash = sha256(Buffer.from(sanitized, "utf8"));
  if (actualHash !== lock.pinnedSha256) {
    throw new Error(
      `x-native-translator SHA-256 mismatch: expected ${lock.pinnedSha256}, got ${actualHash}`,
    );
  }

  NodeFS.mkdirSync(backupDir, { recursive: true });
  if (NodeFS.existsSync(xTargetFile)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    NodeFS.writeFileSync(
      NodePath.join(backupDir, `x-native-translator.${stamp}.user.js`),
      NodeFS.readFileSync(xTargetFile),
    );
    for (const stale of listXBackups().slice(MAX_BACKUPS)) {
      NodeFS.rmSync(NodePath.join(backupDir, stale), { force: true });
    }
  }

  atomicWrite(xTargetFile, sanitized);
  console.log(
    `[browser-scripts] installed ${xTargetFile} (v${lock.version}, sha256=${actualHash.slice(0, 12)})`,
  );
}

function rollback() {
  const backups = listXBackups();
  if (backups.length === 0) {
    console.error(`No x-native-translator backups in ${backupDir}`);
    process.exit(1);
  }
  const latest = NodePath.join(backupDir, backups[0]);
  const content = NodeFS.readFileSync(latest, "utf8");
  atomicWrite(xTargetFile, content);
  console.log(
    `[browser-scripts] rolled back ${xTargetFile} from ${backups[0]} (sha256=${sha256(Buffer.from(content, "utf8")).slice(0, 12)})`,
  );
}

const args = new Set(process.argv.slice(2));
if (args.has("--apply")) {
  await applyLock();
} else if (args.has("--check-upstream")) {
  await checkUpstream();
} else if (args.has("--rollback")) {
  rollback();
} else {
  showStatus();
}
