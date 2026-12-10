#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const defaultRoot = NodeURL.fileURLToPath(new URL("../", import.meta.url));

function sha256File(filePath) {
  return NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(filePath)).digest("hex");
}

function hasValidInstall(targetDir, expectedManifestSha256) {
  const manifestPath = NodePath.join(targetDir, "manifest.json");
  if (!NodeFS.existsSync(manifestPath)) return false;
  return sha256File(manifestPath) === expectedManifestSha256;
}

export async function ensureViolentmonkeyPrepared(root = defaultRoot) {
  const extBaseDir = NodePath.join(root, "apps/desktop/resources/browser-extensions");
  const lockPath = NodePath.join(extBaseDir, "violentmonkey.lock.json");
  if (!NodeFS.existsSync(lockPath)) {
    return;
  }

  const lock = JSON.parse(NodeFS.readFileSync(lockPath, "utf8"));
  if (
    typeof lock.version !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(lock.version) ||
    typeof lock.releaseUrl !== "string" ||
    typeof lock.zipSha256 !== "string" ||
    typeof lock.manifestSha256 !== "string"
  ) {
    throw new Error(`Invalid lockfile: ${lockPath}`);
  }

  const targetDir = NodePath.join(extBaseDir, `violentmonkey-${lock.version}`);
  if (hasValidInstall(targetDir, lock.manifestSha256)) {
    console.log(`[violentmonkey] verified existing ${targetDir}`);
    return;
  }

  console.log(`[violentmonkey] downloading ${lock.releaseUrl}`);
  const response = await fetch(lock.releaseUrl);
  if (!response.ok) {
    throw new Error(`Failed to download Violentmonkey (${response.status}): ${lock.releaseUrl}`);
  }
  const zipBytes = Buffer.from(await response.arrayBuffer());
  const actualZipSha = NodeCrypto.createHash("sha256").update(zipBytes).digest("hex");
  if (actualZipSha !== lock.zipSha256) {
    throw new Error(
      `Violentmonkey zip SHA-256 mismatch: expected ${lock.zipSha256}, got ${actualZipSha}`,
    );
  }

  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-cn-vm-"));
  const zipPath = NodePath.join(tempDir, "violentmonkey.zip");
  const extractDir = NodePath.join(tempDir, "unpacked");
  try {
    NodeFS.writeFileSync(zipPath, zipBytes);
    NodeFS.mkdirSync(extractDir, { recursive: true });
    NodeChildProcess.execFileSync("unzip", ["-q", zipPath, "-d", extractDir], {
      stdio: "inherit",
    });
    if (!hasValidInstall(extractDir, lock.manifestSha256)) {
      throw new Error("Extracted Violentmonkey manifest.json SHA-256 mismatch");
    }
    NodeFS.rmSync(targetDir, { recursive: true, force: true });
    NodeFS.mkdirSync(extBaseDir, { recursive: true });
    NodeFS.cpSync(extractDir, targetDir, { recursive: true });
    console.log(`[violentmonkey] installed ${targetDir} (${lock.version})`);
  } finally {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodePath.resolve(NodeURL.fileURLToPath(import.meta.url))
) {
  await ensureViolentmonkeyPrepared();
}
