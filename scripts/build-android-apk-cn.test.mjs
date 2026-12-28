// 出包来源记录的回归测试：在一次性 git 仓库里跑真实的两个出包脚本，build-tools、gradle、ssh、
// rsync 全部打桩，再用发版脚本预演确认它认得记录。不连任何远端机器或 GitHub。
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { CERT_SHA256, main } from "./publish-android-apk-cn.mjs";
import { sha256 } from "./release-source-cn.mjs";

const VC = "26122617";
const GIT = NodeChildProcess.execFileSync("sh", ["-c", "command -v git"], {
  encoding: "utf8",
}).trim();

const write = (file, text, mode = 0o644) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text, { mode });
};
const sh = (body) => `#!/usr/bin/env bash\nset -eu\n${body}\n`;

function withRepo(run) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "apk-build-"));
  try {
    const repo = NodePath.join(root, "repo");
    for (const name of ["build-android-apk-cn.sh", "build-android-apk-desktop-cn.sh"])
      write(
        NodePath.join(repo, "scripts", name),
        NodeFS.readFileSync(NodePath.join(import.meta.dirname, name)),
        0o755,
      );
    write(
      NodePath.join(
        repo,
        "apps/mobile/node_modules/react-native-enriched-markdown/cpp/highlight/vendor/grammars/.stamp",
      ),
      "",
    );
    write(NodePath.join(repo, "tracked.txt"), "source\n");
    write(NodePath.join(repo, ".gitignore"), "node_modules/\napps/mobile/android/\nexport/\n");

    const stubs = NodePath.join(root, "stubs");
    // prebuild 生成一个假 gradlew；MID_BUILD_EDIT 模拟构建途中有人改了源码。
    write(
      NodePath.join(stubs, "npx"),
      sh(`mkdir -p android
cat >android/gradlew <<'EOF'
#!/usr/bin/env bash
out=app/build/outputs/apk/release
mkdir -p "$out"
printf 'apk ${VC}\\n' >"$out/app-release-unsigned.apk"
printf 'apk ${VC}\\nsigned\\n' >"$out/app-release.apk"
[ -z "\${MID_BUILD_EDIT:-}" ] || echo edited >>"$MID_BUILD_EDIT"
EOF
chmod +x android/gradlew`),
      0o755,
    );
    write(NodePath.join(stubs, "ssh"), sh("cat >/dev/null"), 0o755);
    write(
      NodePath.join(stubs, "rsync"),
      sh(`src="\${@: -2:1}"; dest="\${@: -1}"
case "$src" in *:*.apk) printf 'apk ${VC}\\n' >"$dest" ;; esac`),
      0o755,
    );
    const tools = NodePath.join(root, "sdk/build-tools/37.0.0");
    write(
      NodePath.join(tools, "aapt"),
      sh(`echo "package: name='x' versionCode='${VC}' versionName='2.6.3'"`),
      0o755,
    );
    // SWAP_APK 模拟签名途中同一路径被另一次构建连同记录一起覆盖。
    write(
      NodePath.join(tools, "zipalign"),
      sh(`[ "$1" != -c ] || exit 0
[ -z "\${SWAP_APK:-}" ] || {
  cp "$SWAP_WITH" "$SWAP_APK"
  cp "$SWAP_WITH.source.json" "$SWAP_APK.source.json"
}
cp "\${@: -2:1}" "\${@: -1}"`),
      0o755,
    );
    write(
      NodePath.join(tools, "apksigner"),
      sh(`[ "$1" = sign ] || exit 0
while [ $# -gt 1 ]; do [ "$1" != --out ] || out="$2"; shift; done
{ cat "$1"; echo signed; } >"$out"`),
      0o755,
    );
    const signing = NodePath.join(root, "signing");
    write(NodePath.join(signing, "release.jks"), "fixture");
    write(
      NodePath.join(signing, "signing.properties"),
      "storePassword=fixture\nkeyPassword=fixture\nkeyAlias=fixture\n",
    );

    // 只给白名单环境：不带本机的 git 配置、代理、出包变量，也不受外层 GIT_DIR 影响。
    const env = {
      PATH: `${stubs}:${process.env.PATH}`,
      HOME: root,
      TMPDIR: root,
      ANDROID_HOME: NodePath.join(root, "sdk"),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      // TMPDIR 可能在某个仓库里面：查找父仓到这里为止。
      GIT_CEILING_DIRECTORIES: root,
      T3CODE_DESKTOP_HOST: "fixture.invalid",
    };
    const git = (...args) =>
      NodeChildProcess.execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { env, encoding: "utf8" },
      ).trim();
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
    const head = git("rev-parse", "HEAD");
    const short = git("rev-parse", "--short", "HEAD");

    const script = (name, args, extra = {}) =>
      NodeChildProcess.execFileSync("bash", [NodePath.resolve(repo, "scripts", name), ...args], {
        env: { ...env, ...extra },
        encoding: "utf8",
        stdio: "pipe",
      });
    const out = NodePath.join(root, "out");
    const unsigned = NodePath.join(root, "unsigned/app.apk");
    const signedName = `t3code-fork-2.6.3-${VC}-${short}.apk`;
    const api = {
      repo,
      head,
      short,
      out,
      unsigned,
      signed: NodePath.join(out, signedName),
      full: (extra) =>
        script("build-android-apk-cn.sh", ["--signing-dir", signing, "--out-dir", out], extra),
      buildUnsigned: (extra) =>
        script("build-android-apk-cn.sh", ["--unsigned", "--out-apk", unsigned], extra),
      sign: (commit = short, extra = {}) =>
        script(
          "build-android-apk-cn.sh",
          [
            "--sign-apk",
            unsigned,
            "--signing-dir",
            signing,
            "--out-dir",
            out,
            "--branch",
            "main",
            "--commit",
            commit,
          ],
          extra,
        ),
      desktop: (...args) =>
        script(
          "build-android-apk-desktop-cn.sh",
          args.length ? args : ["--signing-dir", signing, "--out-dir", out],
        ),
      /** 没有 .git 的导出目录：放在 repo/ 下是被父仓忽略的子目录，否则没有父仓。 */
      exportedDesktop: (place, ...args) => {
        const scripts = NodePath.join(root, place, "scripts");
        NodeFS.cpSync(NodePath.join(repo, "scripts"), scripts, { recursive: true });
        NodeAssert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
        script(NodePath.join(scripts, "build-android-apk-desktop-cn.sh"), args);
      },
      signingArgs: ["--signing-dir", signing, "--out-dir", out],
      record: (apk = NodePath.join(out, signedName)) =>
        NodeFS.existsSync(`${apk}.source.json`)
          ? JSON.parse(NodeFS.readFileSync(`${apk}.source.json`, "utf8"))
          : undefined,
      /** 真实发版脚本的预演；只有来源记录对得上且提交是 main 当前提交时才给出计划。 */
      preview: () =>
        main(["--apk-dir", out], {
          log: () => {},
          inspect: () => ({
            badging: [
              `package: name='com.t3tools.t3code' versionCode='${VC}'`,
              "application-label:'Yuezhan'",
              "native-code: 'arm64-v8a'",
              "",
            ].join("\n"),
            signature: `V3.0 Signer: certificate SHA-256 digest: ${CERT_SHA256}\n`,
          }),
          gh: (...args) => {
            if (args[1].includes("/compare/")) {
              NodeAssert.ok(args[1].includes(`${head}...main`));
              return "identical\n";
            }
            return "[[]]";
          },
        }),
      dirty: () => NodeFS.appendFileSync(NodePath.join(repo, "tracked.txt"), "uncommitted\n"),
      hideUntracked: () => {
        git("config", "status.showUntrackedFiles", "no");
        write(NodePath.join(repo, "untracked.txt"), "new source\n");
      },
      breakStatus: () =>
        write(
          NodePath.join(stubs, "git"),
          sh(`case " $* " in *" status "*) exit 128 ;; esac\nexec '${GIT}' "$@"`),
          0o755,
        ),
    };
    run(api);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

NodeTest.test("local full build from a clean tree is publishable", () =>
  withRepo((r) => {
    r.full();
    NodeAssert.equal(r.record().commit, r.head);
    NodeAssert.equal(r.preview(), "planned");
  }),
);

NodeTest.test("dirty or mid-build edited trees leave no record", () => {
  withRepo((r) => {
    r.dirty();
    r.full();
    NodeAssert.equal(r.record(), undefined);
    NodeAssert.throws(() => r.preview(), /来源记录/);
  });
  withRepo((r) => {
    r.full({ MID_BUILD_EDIT: NodePath.join(r.repo, "tracked.txt") });
    NodeAssert.equal(r.record(), undefined);
    NodeAssert.throws(() => r.preview(), /来源记录/);
  });
});

NodeTest.test("untracked files count and a failing git status is not clean", () => {
  for (const spoil of ["hideUntracked", "breakStatus"]) {
    for (const build of ["full", "desktop"]) {
      withRepo((r) => {
        r[spoil]();
        r[build]();
        NodeAssert.ok(NodeFS.existsSync(r.signed), `${spoil}/${build} still builds for local use`);
        NodeAssert.equal(r.record(), undefined, `${spoil}/${build}`);
      });
    }
  }
});

NodeTest.test("signing is bound to one snapshot of its input", () => {
  const replacement = (r, body, commit) => {
    const file = `${r.unsigned}.next`;
    write(file, body);
    write(`${file}.source.json`, `${JSON.stringify({ commit, sha256: sha256(body) })}\n`);
    return { SWAP_APK: r.unsigned, SWAP_WITH: file };
  };
  // 试用包签名途中被 main 新构建覆盖：签出的仍是试用包，不能带上 main 的记录。
  withRepo((r) => {
    write(r.unsigned, `apk ${VC}\ntrial\n`);
    r.sign(r.short, replacement(r, `apk ${VC}\n`, r.head));
    NodeAssert.equal(NodeFS.readFileSync(r.signed, "utf8"), `apk ${VC}\ntrial\nsigned\n`);
    NodeAssert.equal(r.record(), undefined);
  });
  // 反过来，正当的 main 包被别的构建覆盖：记录仍属于实际签名的这份。
  withRepo((r) => {
    r.buildUnsigned();
    r.sign(r.short, replacement(r, `apk ${VC}\ntrial\n`, "0".repeat(40)));
    NodeAssert.equal(NodeFS.readFileSync(r.signed, "utf8"), `apk ${VC}\nsigned\n`);
    NodeAssert.equal(r.record().commit, r.head);
  });
});

NodeTest.test("unsigned build followed by M3 signing carries the record over", () =>
  withRepo((r) => {
    r.buildUnsigned();
    NodeAssert.equal(r.record(r.unsigned).commit, r.head);
    r.sign();
    NodeAssert.equal(r.record().commit, r.head);
    NodeAssert.equal(r.preview(), "planned");
  }),
);

NodeTest.test("the computer manifest carries the signed APK's size and digest", () =>
  withRepo((r) => {
    r.buildUnsigned();
    r.sign();
    const body = NodeFS.readFileSync(r.signed, "utf8");
    NodeAssert.deepEqual(
      JSON.parse(NodeFS.readFileSync(NodePath.join(r.out, "latest.json"), "utf8")),
      {
        file: NodePath.basename(r.signed),
        versionCode: Number(VC),
        size: Buffer.byteLength(body),
        sha256: sha256(body),
      },
    );
  }),
);

NodeTest.test("signing drops records that do not match the input", () => {
  withRepo((r) => {
    r.dirty();
    r.buildUnsigned();
    r.sign();
    NodeAssert.equal(r.record(), undefined);
  });
  withRepo((r) => {
    r.buildUnsigned();
    NodeFS.writeFileSync(r.unsigned, `apk ${VC}\ntrial\n`);
    r.sign();
    NodeAssert.equal(r.record(), undefined);
    NodeAssert.throws(() => r.preview(), /来源记录/);
  });
  withRepo((r) => {
    r.buildUnsigned();
    r.sign("abcdef0");
    NodeAssert.equal(NodeFS.readdirSync(r.out).filter((n) => n.endsWith(".source.json")).length, 0);
  });
});

NodeTest.test("a source copy without .git still builds, without a record", () =>
  withRepo((r) => {
    NodeFS.rmSync(NodePath.join(r.repo, ".git"), { recursive: true });
    r.buildUnsigned();
    NodeAssert.ok(NodeFS.existsSync(r.unsigned));
    NodeAssert.equal(r.record(r.unsigned), undefined);
  }),
);

NodeTest.test("desktop build records the M3 source around the sync", () => {
  withRepo((r) => {
    r.desktop();
    NodeAssert.equal(r.record().commit, r.head);
    NodeAssert.equal(r.preview(), "planned");
    r.desktop("--unsigned-only", "--out-apk", r.unsigned);
    NodeAssert.equal(r.record(r.unsigned).commit, r.head);
  });
  withRepo((r) => {
    r.dirty();
    r.desktop();
    NodeAssert.equal(r.record(), undefined);
    NodeAssert.throws(() => r.preview(), /来源记录/);
  });
});

NodeTest.test("an export directory without .git never borrows a surrounding repository", () => {
  for (const place of ["repo/export", "export"]) {
    withRepo((r) => {
      r.exportedDesktop(place, "--unsigned-only", "--out-apk", r.unsigned);
      NodeAssert.ok(NodeFS.existsSync(r.unsigned), place);
      NodeAssert.equal(r.record(r.unsigned), undefined, place);
      r.exportedDesktop(place, ...r.signingArgs);
      const trial = NodeFS.readdirSync(NodePath.join(r.out, "trial"));
      NodeAssert.ok(
        trial.some((name) => name.endsWith("-nogit.apk")),
        place,
      );
      NodeAssert.ok(!trial.some((name) => name.endsWith(".source.json")), place);
    });
  }
});

NodeTest.test("pruned APKs take their records with them", () =>
  withRepo((r) => {
    for (const [index, name] of ["a", "b"].entries()) {
      const apk = NodePath.join(r.out, `t3code-fork-2.6.3-${index}-${name}.apk`);
      write(apk, name);
      write(`${apk}.source.json`, "{}");
      NodeFS.utimesSync(apk, new Date(index * 1000), new Date(index * 1000));
    }
    r.full();
    NodeAssert.deepEqual(
      NodeFS.readdirSync(r.out).sort(),
      [
        "latest.json",
        `t3code-fork-2.6.3-${VC}-${r.short}.apk`,
        `t3code-fork-2.6.3-${VC}-${r.short}.apk.source.json`,
        "t3code-fork-2.6.3-1-b.apk",
        "t3code-fork-2.6.3-1-b.apk.source.json",
      ].sort(),
    );
  }),
);
