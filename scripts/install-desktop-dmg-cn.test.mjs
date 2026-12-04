import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  atomicSwapApp,
  findAppPids,
  resolveDmgPath,
  verifyCandidateDigest,
} from "./install-desktop-dmg-cn.mjs";

function withTempDir(fn) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "install-dmg-test-"));
  try {
    return fn(dir);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

NodeTest.describe("install-desktop-dmg-cn", () => {
  NodeTest.it("picks the newest arm64 DMG in release/ when --dmg is omitted", () => {
    withTempDir((dir) => {
      const releaseDir = NodePath.join(dir, "release");
      NodeFS.mkdirSync(releaseDir, { recursive: true });
      const older = NodePath.join(releaseDir, "T3-Code-0.1.14-nightly.20261202.1-arm64.dmg");
      const newer = NodePath.join(releaseDir, "T3-Code-0.1.14-nightly.20261203.2-arm64.dmg");
      NodeFS.writeFileSync(older, "old");
      NodeFS.writeFileSync(newer, "new");
      NodeFS.utimesSync(older, new Date(1000), new Date(1000));
      NodeFS.utimesSync(newer, new Date(2000), new Date(2000));

      NodeAssert.equal(resolveDmgPath(dir), newer);
    });
  });

  NodeTest.it("rejects a DMG whose SHA-256 disagrees with its candidate manifest", () => {
    withTempDir((dir) => {
      const dmg = NodePath.join(dir, "T3-Code-test-arm64.dmg");
      NodeFS.writeFileSync(dmg, "real-bytes");
      NodeFS.writeFileSync(
        `${dmg}.candidate.json`,
        JSON.stringify({
          sha256: "0000000000000000000000000000000000000000000000000000000000000000",
        }),
      );

      NodeAssert.throws(() => verifyCandidateDigest(dmg), /SHA-256 校验失败/);
    });
  });

  NodeTest.it("atomically replaces an existing app and cleans up backup", () => {
    withTempDir((dir) => {
      const target = NodePath.join(dir, "T3 Code (Nightly).app");
      const staged = NodePath.join(dir, ".T3 Code (Nightly).app.staging.1");
      const backup = NodePath.join(dir, ".T3 Code (Nightly).app.backup.1");
      NodeFS.mkdirSync(target);
      NodeFS.writeFileSync(NodePath.join(target, "ver.txt"), "old");
      NodeFS.mkdirSync(staged);
      NodeFS.writeFileSync(NodePath.join(staged, "ver.txt"), "new");

      atomicSwapApp({ stagedPath: staged, targetPath: target, backupPath: backup });

      NodeAssert.equal(NodeFS.readFileSync(NodePath.join(target, "ver.txt"), "utf8"), "new");
      NodeAssert.equal(NodeFS.existsSync(staged), false);
      NodeAssert.equal(NodeFS.existsSync(backup), false);
    });
  });

  NodeTest.it("rolls back the backup if moving the staged app into place fails", () => {
    withTempDir((dir) => {
      const target = NodePath.join(dir, "T3 Code (Nightly).app");
      const staged = NodePath.join(dir, ".T3 Code (Nightly).app.staging.1");
      const backup = NodePath.join(dir, ".T3 Code (Nightly).app.backup.1");
      NodeFS.mkdirSync(target);
      NodeFS.writeFileSync(NodePath.join(target, "ver.txt"), "old");
      NodeFS.mkdirSync(staged);

      let calls = 0;
      const flakyFs = {
        existsSync: NodeFS.existsSync,
        rmSync: NodeFS.rmSync,
        renameSync(from, to) {
          calls += 1;
          if (calls === 2) throw new Error("simulated rename error");
          return NodeFS.renameSync(from, to);
        },
      };

      NodeAssert.throws(
        () =>
          atomicSwapApp({
            stagedPath: staged,
            targetPath: target,
            backupPath: backup,
            fs: flakyFs,
          }),
        /simulated rename error/,
      );
      NodeAssert.equal(NodeFS.readFileSync(NodePath.join(target, "ver.txt"), "utf8"), "old");
      NodeAssert.equal(NodeFS.existsSync(backup), false);
    });
  });

  NodeTest.it("matches only processes inside the exact app bundle path", () => {
    const ps = [
      "  101 /Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)",
      "  102 /Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly) --helper",
      "  205 /Applications/Other.app/Contents/MacOS/Other --arg /Applications/T3 Code (Nightly).app",
      "  309 /usr/bin/node /Users/me/t3code-cn/scripts/install-desktop-dmg-cn.mjs",
    ].join("\n");

    NodeAssert.deepEqual(findAppPids("/Applications/T3 Code (Nightly).app", ps), [101, 102]);
  });
});
