import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { CERT_SHA256, main, runGh } from "./publish-android-apk-cn.mjs";
import { sha256 } from "./release-source-cn.mjs";

const OLD = 26122611;
const NEW = 26122617;
const NEXT = 26122709;
const COMMIT = "d1c939e8db8c5097fa59b5ca11f09ecf54c97d15";
const SHORT = COMMIT.slice(0, 11);
const DESKTOP_TAG = "cn-v0.1.19-nightly.20261226.6820";
const TITLE = "J3 Code 安卓版（非官方）";

// 取自本机 build-tools 37 对现役 APK 的实际输出格式。
const inspection = (versionCode, over = {}) => {
  const {
    name = "com.t3tools.t3code",
    label = "J3 Code",
    cert = CERT_SHA256,
    extra = "",
    abis = "'arm64-v8a'",
  } = over;
  return {
    badging: [
      `package: name='${name}' versionCode='${versionCode}' versionName='2.6.3' platformBuildVersionName='17'`,
      `application-label:'${label}'`,
      `application-label-zh-CN:'${label}'`,
      extra,
      `native-code: ${abis}`,
      "",
    ].join("\n"),
    signature: [
      "V3.0 Signer: certificate DN: CN=T3 Code Fork, O=personal",
      `V3.0 Signer: certificate SHA-256 digest: ${cert}`,
      "",
    ].join("\n"),
  };
};

/** 在匹配的那次 gh 调用成功返回后，模拟远端发生的变化。 */
const after = (github, match, act) => ({
  ...github,
  gh: (...args) => {
    const out = github.gh(...args);
    if (match(args)) act();
    return out;
  },
});
const uploadOf = (name) => (args) => args[1] === "upload" && NodePath.basename(args[3]) === name;

const refusal = (run) => {
  try {
    run();
  } catch (error) {
    return error.message;
  }
  return NodeAssert.fail("expected a refusal");
};

// 假 APK 的内容是 `apk <versionCode>…`；其他内容像真 aapt 一样直接报错。
const inspectFake = (apk, over) => {
  const match = /^apk (\d+)/.exec(NodeFS.readFileSync(apk, "utf8"));
  if (!match) throw new Error("aapt: not a valid APK");
  return inspection(Number(match[1]), over);
};

const assetOf = (id, name, content) => ({
  id,
  name,
  content: content.toString(),
  size: content.length,
  digest: `sha256:${sha256(content)}`,
  state: "uploaded",
});

/** 内存里的发版仓。每次写操作后检查公开清单指向的包还在；可让任一次写操作在生效前或生效后失败。 */
function fakeGitHub() {
  const releases = [
    {
      id: 1,
      tag_name: DESKTOP_TAG,
      draft: false,
      prerelease: false,
      assets: [{ id: 1, name: "PROVENANCE.json", state: "uploaded" }],
    },
  ];
  const writes = [];
  const state = { compare: "identical" };
  let nextId = 100;
  let fault;
  const android = () => releases.find((r) => r.tag_name === "android-latest");
  const asset = (name) => android()?.assets.find((a) => a.name === name);
  const byId = (path) => android().assets.find((a) => a.id === Number(path.split("/").at(-1)));
  const served = () => {
    const manifest = JSON.parse(asset("latest.json").content);
    const apk = asset(manifest.file);
    return (
      apk?.state === "uploaded" &&
      apk.size === manifest.size &&
      apk.digest === `sha256:${manifest.sha256}`
    );
  };
  const assertOnline = () => {
    if (android() && !android().draft && asset("latest.json"))
      NodeAssert.ok(served(), "public manifest points to an unavailable APK");
  };
  const write = (op, apply) => {
    writes.push(op);
    const hit = fault?.match(op, writes.length - 1);
    if (hit) {
      const { applied, after } = fault;
      fault = undefined;
      if (applied) apply();
      after?.();
      assertOnline();
      throw new Error(`injected failure: ${op}`);
    }
    apply();
    assertOnline();
  };
  const create = (fields) =>
    releases.push({
      id: 2,
      tag_name: "android-latest",
      name: TITLE,
      prerelease: true,
      assets: [],
      ...fields,
    });
  const gh = (...args) => {
    if (args[0] === "release" && args[1] === "upload") {
      NodeAssert.equal(args[2], "android-latest");
      const name = NodePath.basename(args[3]);
      const uploaded = assetOf(nextId++, name, NodeFS.readFileSync(args[3]));
      write(`upload:${name}`, () => {
        NodeAssert.ok(!asset(name), `duplicate asset ${name}`);
        android().assets.push(uploaded);
      });
      return "";
    }
    if (args[0] === "release" && args[1] === "download") {
      const file = args[args.indexOf("--output") + 1];
      NodeFS.writeFileSync(file, asset(args[args.indexOf("--pattern") + 1]).content);
      return "";
    }
    NodeAssert.equal(args[0], "api");
    if (args[1] === "-X") {
      const path = args[3];
      if (/\/releases\/\d+$/.test(path)) {
        write("publish", () => {
          NodeAssert.ok(asset("latest.json") && served(), "draft published before it was complete");
          NodeAssert.ok(args.includes("draft=false") && args.includes("make_latest=false"));
          NodeAssert.ok(args.includes("prerelease=true"));
          android().draft = false;
        });
        return "";
      }
      const target = byId(path);
      if (args[2] === "DELETE") {
        write(`delete:${target.name}`, () => {
          android().assets = android().assets.filter((a) => a !== target);
        });
      } else {
        const name = args[5].replace(/^name=/, "");
        write(`rename:${target.name}>${name}`, () => (target.name = name));
      }
      return "";
    }
    if (args[1] === "-H") return byId(args[3]).content;
    const path = args[1];
    if (path.includes("/compare/")) {
      NodeAssert.ok(path.includes(`${COMMIT}...main`), "compare must use the recorded commit");
      return `${state.compare}\n`;
    }
    if (path.endsWith("/releases") && args.length > 2) {
      NodeAssert.ok(args.includes("draft=true") && args.includes("prerelease=true"));
      NodeAssert.ok(args.includes("make_latest=false") && args.includes(`name=${TITLE}`));
      write("draft", () => create({ draft: true }));
      return JSON.stringify(android());
    }
    if (path.includes("/assets?")) {
      const id = Number(/releases\/(\d+)\/assets/.exec(path)[1]);
      NodeAssert.ok(args.includes("--paginate") && args.includes("--slurp"));
      const { assets } = releases.find((r) => r.id === id);
      return JSON.stringify(
        Array.from({ length: Math.ceil(assets.length / 2) }, (_, page) =>
          assets.slice(page * 2, page * 2 + 2),
        ),
      );
    }
    NodeAssert.match(path, /\/releases\?per_page=100$/);
    return JSON.stringify([releases]);
  };
  return {
    gh,
    state,
    writes,
    releases,
    android,
    asset,
    create,
    /** 以 op 开头的下一次写操作失败。 */
    failOn: (op, after) => (fault = { match: (name) => name.startsWith(op), after }),
    /** 从现在起第 index 次写操作失败；applied 表示远端已生效但回应丢失。 */
    failAt: (index, applied) => {
      const at = writes.length + index;
      fault = { match: (_, i) => i === at, applied };
    },
    remove: (name) => (android().assets = android().assets.filter((a) => a.name !== name)),
    put: (name, content) => {
      android().assets = android().assets.filter((a) => a.name !== name);
      android().assets.push(assetOf(nextId++, name, Buffer.from(content)));
    },
    manifest: () => JSON.parse(asset("latest.json").content),
    names: () =>
      android()
        .assets.map((a) => a.name)
        .sort(),
  };
}

function withFixture(run) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "apk-release-test-"));
  try {
    const notes = NodePath.join(root, "notes.md");
    NodeFS.writeFileSync(notes, "fixture notes");
    const build = (versionCode, { dir = "apk", body = `apk ${versionCode}`, record } = {}) => {
      const apkDir = NodePath.join(root, dir);
      NodeFS.mkdirSync(apkDir, { recursive: true });
      const file = `t3code-fork-2.6.3-${versionCode}-${SHORT}.apk`;
      NodeFS.writeFileSync(NodePath.join(apkDir, file), body);
      const source = NodePath.join(apkDir, `${file}.source.json`);
      NodeFS.rmSync(source, { force: true });
      if (record !== null)
        NodeFS.writeFileSync(
          source,
          JSON.stringify({ commit: COMMIT, sha256: sha256(body), ...record }),
        );
      NodeFS.writeFileSync(
        NodePath.join(apkDir, "latest.json"),
        JSON.stringify({ file, versionCode }),
      );
      return apkDir;
    };
    const call = (github, args, over) =>
      main(args, { gh: github.gh, log: () => {}, inspect: (apk) => inspectFake(apk, over) });
    const publish = (github, apkDir, { execute = true, over, notesFile = notes } = {}) =>
      call(
        github,
        [
          "--apk-dir",
          apkDir,
          ...(notesFile ? ["--notes-file", notesFile] : []),
          ...(execute ? ["--execute"] : []),
        ],
        over,
      );
    const roll = (github, target, { execute = true, over } = {}) =>
      call(github, ["--rollback", String(target), ...(execute ? ["--execute"] : [])], over);
    /** 已公开 OLD 和 NEW 两版。 */
    const released = () => {
      const github = fakeGitHub();
      publish(github, build(OLD));
      publish(github, build(NEW));
      github.writes.length = 0;
      return github;
    };
    run({ root, build, publish, roll, released });
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

NodeTest.test("bad packages are refused before any GitHub write", () =>
  withFixture(({ build, publish }) => {
    const apkDir = build(NEW);
    const cases = [
      [{ label: "T3 Code" }, /应用名称/],
      [{ name: "com.t3tools.t3code.dev" }, /包名/],
      [{ extra: "application-debuggable" }, /调试包/],
      [{ extra: "testOnly='-1'" }, /调试包/],
      [{ cert: "0".repeat(64) }, /签名/],
      [{ abis: "'arm64-v8a' 'x86_64'" }, /ABI/],
    ];
    for (const [over, message] of cases) {
      const github = fakeGitHub();
      NodeAssert.throws(() => publish(github, apkDir, { over }), message);
      NodeAssert.deepEqual(github.writes, []);
    }
  }),
);

NodeTest.test("wrong versionCode, trial output and unsafe manifests are refused", () =>
  withFixture(({ root, build, publish }) => {
    const github = fakeGitHub();
    const apkDir = build(NEW);
    const rewrite = (manifest) =>
      NodeFS.writeFileSync(NodePath.join(apkDir, "latest.json"), JSON.stringify(manifest));
    for (const manifest of [
      { file: `t3code-fork-2.6.3-${OLD}-${SHORT}.apk`, versionCode: NEW },
      { file: `../t3code-fork-2.6.3-${NEW}-${SHORT}.apk`, versionCode: NEW },
      { file: `trial/t3code-fork-2.6.3-${NEW}-${SHORT}.apk`, versionCode: NEW },
      { file: "app-release.apk", versionCode: NEW },
    ]) {
      rewrite(manifest);
      NodeAssert.throws(() => publish(github, apkDir), /不成对/);
    }
    NodeAssert.throws(() => publish(github, build(NEW, { body: `apk ${OLD}` })), /APK versionCode/);
    const trial = build(NEW, { dir: "apk/trial" });
    NodeAssert.throws(() => publish(github, trial), /trial/);
    NodeFS.symlinkSync(trial, NodePath.join(root, "alias"));
    NodeAssert.throws(() => publish(github, NodePath.join(root, "alias")), /trial/);
    const linked = build(NEW, { dir: "linked" });
    const file = `t3code-fork-2.6.3-${NEW}-${SHORT}.apk`;
    NodeFS.rmSync(NodePath.join(linked, file));
    NodeFS.symlinkSync(NodePath.join(trial, file), NodePath.join(linked, file));
    NodeAssert.throws(() => publish(github, linked), /trial/);
    NodeAssert.deepEqual(github.writes, []);
  }),
);

NodeTest.test("only a recorded build of the current main head is published", () =>
  withFixture(({ build, publish }) => {
    const github = fakeGitHub();
    for (const compare of ["ahead", "behind", "diverged"]) {
      github.state.compare = compare;
      NodeAssert.throws(() => publish(github, build(NEW)), /不是远端 main 当前提交/, compare);
    }
    github.state.compare = "identical";
    for (const record of [null, { sha256: sha256("another build") }, { commit: "0".repeat(40) }])
      NodeAssert.throws(() => publish(github, build(NEW, { record })), /来源记录/);
    // 试用包覆盖到正式文件名上：原记录的摘要对不上。
    const apkDir = build(NEW);
    NodeFS.writeFileSync(
      NodePath.join(apkDir, `t3code-fork-2.6.3-${NEW}-${SHORT}.apk`),
      `apk ${NEW} trial`,
    );
    NodeAssert.throws(() => publish(github, apkDir), /来源记录/);
    NodeAssert.deepEqual(github.writes, []);
  }),
);

NodeTest.test("main moving during the upload keeps the manifest unchanged", () =>
  withFixture(({ build, publish }) => {
    const github = fakeGitHub();
    publish(github, build(OLD));
    const moving = {
      ...github,
      gh: (...args) => {
        const out = github.gh(...args);
        if (args[1] === "upload") github.state.compare = "ahead";
        return out;
      },
    };
    NodeAssert.throws(() => publish(moving, build(NEW)), /不是远端 main 当前提交/);
    NodeAssert.equal(github.manifest().versionCode, OLD);
  }),
);

NodeTest.test("dry run is the default and writes nothing", () =>
  withFixture(({ build, publish, roll, released }) => {
    const empty = fakeGitHub();
    NodeAssert.equal(publish(empty, build(NEW), { execute: false, notesFile: null }), "planned");
    NodeAssert.deepEqual(empty.writes, []);
    const github = released();
    NodeAssert.equal(publish(github, build(NEXT), { execute: false }), "planned");
    NodeAssert.equal(roll(github, OLD, { execute: false }), "planned");
    NodeAssert.deepEqual(github.writes, []);
  }),
);

NodeTest.test("first publish stays a draft until complete and leaves desktop releases alone", () =>
  withFixture(({ build, publish }) => {
    const github = fakeGitHub();
    const desktop = JSON.stringify(github.releases[0]);
    const apkDir = build(NEW);
    NodeAssert.throws(() => publish(github, apkDir, { notesFile: null }), /notes-file/);
    NodeAssert.deepEqual(github.writes, []);
    NodeAssert.equal(publish(github, apkDir), "published");
    NodeAssert.deepEqual(github.writes, [
      "draft",
      `upload:yuezhan-${NEW}.apk`,
      "upload:latest.next.json",
      "rename:latest.next.json>latest.json",
      "publish",
    ]);
    NodeAssert.equal(github.android().draft, false);
    NodeAssert.deepEqual(github.manifest(), {
      file: `yuezhan-${NEW}.apk`,
      versionCode: NEW,
      size: Buffer.byteLength(`apk ${NEW}`),
      sha256: sha256(`apk ${NEW}`),
    });
    NodeAssert.deepEqual(github.names(), ["latest.json", `yuezhan-${NEW}.apk`]);
    NodeAssert.equal(JSON.stringify(github.releases[0]), desktop);

    github.writes.length = 0;
    NodeAssert.equal(publish(github, apkDir), "current");
    NodeAssert.deepEqual(github.writes, []);
  }),
);

NodeTest.test("an interrupted first publish resumes the same draft", () => {
  for (let index = 0; index < 5; index++) {
    for (const applied of [false, true]) {
      withFixture(({ build, publish }) => {
        const github = fakeGitHub();
        const apkDir = build(NEW);
        github.failAt(index, applied);
        NodeAssert.throws(() => publish(github, apkDir), /injected/);
        // 草稿是否公开须由人决定：不带说明的每日任务不能替人公开。
        if (github.android()?.draft) {
          github.writes.length = 0;
          NodeAssert.throws(() => publish(github, apkDir, { notesFile: null }), /notes-file/);
          NodeAssert.deepEqual(github.writes, []);
        }
        publish(github, apkDir);
        NodeAssert.equal(github.releases.length, 2, `${index}/${applied}`);
        NodeAssert.equal(github.android().draft, false, `${index}/${applied}`);
        NodeAssert.equal(github.manifest().versionCode, NEW);
      });
    }
  }
});

NodeTest.test("unrecoverable drafts are refused without writes", () =>
  withFixture(({ build, publish }) => {
    const sameVersion = fakeGitHub();
    sameVersion.create({ draft: true });
    sameVersion.put(`yuezhan-${NEW}.apk`, "apk other build");
    // 同版冲突的草稿光提高版本号解决不了，须先由人核对草稿。
    const listed = fakeGitHub();
    listed.create({ draft: true });
    listed.put(`yuezhan-${NEW}.apk`, `apk ${NEW}`);
    listed.put(
      "latest.json",
      JSON.stringify({
        file: `yuezhan-${NEW}.apk`,
        versionCode: NEW,
        size: 1,
        sha256: "0".repeat(64),
      }),
    );
    for (const github of [sameVersion, listed])
      for (const execute of [false, true]) {
        const text = refusal(() => publish(github, build(NEW), { execute }));
        NodeAssert.match(text, /草稿未公开.*不同.*核对/);
        NodeAssert.doesNotMatch(text, /请出更高版本/);
      }

    const leftover = fakeGitHub();
    leftover.create({ draft: true });
    leftover.put(`yuezhan-${OLD}.apk`, `apk ${OLD}`);
    NodeAssert.throws(() => publish(leftover, build(NEW)), /多余资产/);

    for (const fields of [{ name: "手工草稿" }, { prerelease: false }]) {
      const foreign = fakeGitHub();
      foreign.create({ draft: true, ...fields });
      NodeAssert.throws(() => publish(foreign, build(NEW)), /请人工检查/);
      NodeAssert.deepEqual(foreign.writes, []);
    }
    NodeAssert.deepEqual([...sameVersion.writes, ...listed.writes, ...leftover.writes], []);
  }),
);

NodeTest.test("conflicts, regressions and a non-prerelease tag are refused", () =>
  withFixture(({ build, publish }) => {
    const github = fakeGitHub();
    publish(github, build(NEW));
    github.writes.length = 0;
    NodeAssert.throws(
      () => publish(github, build(NEW, { body: `apk ${NEW} again` })),
      /不同内容.*请出更高版本/,
    );
    NodeAssert.throws(() => publish(github, build(OLD)), /拒绝回退/);
    github.android().prerelease = false;
    NodeAssert.throws(() => publish(github, build(NEXT)), /预发布/);
    NodeAssert.deepEqual(github.writes, []);
  }),
);

NodeTest.test(
  "an interrupted or corrupted APK upload keeps the old manifest and a rerun recovers",
  () =>
    withFixture(({ build, publish }) => {
      const github = fakeGitHub();
      publish(github, build(OLD));
      const apkDir = build(NEW);
      const name = `yuezhan-${NEW}.apk`;
      github.failOn(`upload:${name}`, () =>
        github.android().assets.push({ id: 7, name, state: "starter", size: 0 }),
      );
      NodeAssert.throws(() => publish(github, apkDir), /injected/);
      NodeAssert.equal(github.manifest().versionCode, OLD);
      NodeAssert.equal(publish(github, apkDir), "published");
      NodeAssert.equal(github.manifest().versionCode, NEW);
      NodeAssert.equal(github.asset(name).state, "uploaded");

      const next = build(NEXT);
      const bad = {
        ...github,
        gh: (...args) => {
          const out = github.gh(...args);
          if (args[1] === "upload") github.asset(`yuezhan-${NEXT}.apk`).digest = "sha256:bad";
          return out;
        },
      };
      NodeAssert.throws(() => publish(bad, next), /上传后核对不符/);
      NodeAssert.equal(github.manifest().versionCode, NEW);
    }),
);

NodeTest.test("an interrupted manifest switch is completed by the next run", () => {
  for (let index = 1; index < 4; index++) {
    for (const applied of [false, true]) {
      // moved：中断后 main 前进，本机这次的包不再合格，仍要先把清单补齐。
      for (const moved of [false, true]) {
        withFixture(({ build, publish }) => {
          const github = fakeGitHub();
          publish(github, build(OLD));
          const apkDir = build(NEW);
          github.failAt(index, applied);
          NodeAssert.throws(() => publish(github, apkDir), /injected/);
          // 清单还指着旧版时不再切；缺失时凭暂存清单补齐。
          const stays =
            moved && github.asset("latest.json") && github.manifest().versionCode === OLD;
          const missing = !github.asset("latest.json");
          if (moved) github.state.compare = "ahead";
          if (missing) NodeAssert.equal(publish(github, apkDir), "resumed");
          else if (moved)
            NodeAssert.throws(() => publish(github, apkDir), /不是远端 main 当前提交/);
          else publish(github, apkDir);
          const want = stays ? OLD : NEW;
          NodeAssert.equal(github.manifest().versionCode, want, `${index}/${applied}/${moved}`);
        });
      }
    }
  }
});

NodeTest.test("a draft holding anything beyond the APK and manifest is never published", () =>
  withFixture(({ build, publish }) => {
    const apkDir = build(NEW);
    const name = `yuezhan-${NEW}.apk`;

    // 停在公开那一步：草稿里本来正好是 APK 与清单，之后多出暂存清单。
    const stale = fakeGitHub();
    stale.failAt(4, false);
    NodeAssert.throws(() => publish(stale, apkDir), /injected failure: publish/);
    stale.put("latest.next.json", "stale");
    stale.writes.length = 0;
    for (const execute of [false, true])
      NodeAssert.throws(() => publish(stale, apkDir, { execute }), /多余资产 latest\.next\.json/);
    NodeAssert.deepEqual(stale.writes, []);

    const added = fakeGitHub();
    const late = after(added, uploadOf(name), () => added.put("build.log", "log"));
    NodeAssert.throws(() => publish(late, apkDir), /多余资产 build\.log/);

    const swapped = fakeGitHub();
    const tampered = after(
      swapped,
      (args) => args.includes("name=latest.json"),
      () => swapped.put(name, "apk swapped"),
    );
    NodeAssert.throws(() => publish(tampered, apkDir), /不合格/);

    for (const github of [stale, added, swapped]) {
      NodeAssert.equal(github.android().draft, true);
      NodeAssert.ok(!github.writes.includes("publish"));
    }
    NodeAssert.ok(added.asset("build.log"), "unknown files are left for a human");

    added.remove("build.log");
    NodeAssert.equal(publish(added, apkDir), "published");
  }),
);

NodeTest.test("completing an interrupted switch does nothing else in that run", () =>
  withFixture(({ build, publish }) => {
    const github = fakeGitHub();
    publish(github, build(OLD));
    github.failAt(2, true);
    NodeAssert.throws(() => publish(github, build(NEW)), /injected failure: delete:latest\.json/);
    const next = build(NEXT);
    github.writes.length = 0;
    NodeAssert.equal(publish(github, next, { execute: false }), "planned");
    NodeAssert.deepEqual(github.writes, []);
    NodeAssert.equal(publish(github, next), "resumed");
    NodeAssert.deepEqual(github.writes, ["rename:latest.next.json>latest.json"]);
    NodeAssert.equal(github.manifest().versionCode, NEW);
    NodeAssert.equal(publish(github, next), "published");
    NodeAssert.equal(github.manifest().versionCode, NEXT);
  }),
);

NodeTest.test(
  "a dry run refuses an unfinished switch or rollback that execution would refuse",
  () => {
    const apk = `yuezhan-${OLD}.apk`;
    const damage = {
      missing: (github) => github.remove(apk),
      size: (github) => github.asset(apk).size++,
      digest: (github) => (github.asset(apk).digest = `sha256:${"0".repeat(64)}`),
    };
    // 清单停在“旧的已删、暂存未改名”，或回滚意图已传、清单还没切。
    const interrupted = {
      "latest.next.json": ({ build, publish }) => {
        const github = fakeGitHub();
        github.failAt(3, false);
        NodeAssert.throws(() => publish(github, build(OLD)), /injected failure: rename/);
        github.android().draft = false;
        return github;
      },
      "rollback.json": ({ roll, released }) => {
        const github = released();
        github.failAt(1, false);
        NodeAssert.throws(() => roll(github, OLD), /injected failure: upload:latest\.next\.json/);
        return github;
      },
    };
    for (const [left, interrupt] of Object.entries(interrupted))
      for (const [kind, spoil] of Object.entries(damage))
        withFixture((fixture) => {
          const github = interrupt(fixture);
          NodeAssert.ok(github.asset(left), left);
          spoil(github);
          github.writes.length = 0;
          const apkDir = fixture.build(NEXT);
          for (const execute of [false, true])
            NodeAssert.match(
              refusal(() => fixture.publish(github, apkDir, { execute })),
              /缺失或内容与清单不符/,
              `${left}/${kind}/${execute}`,
            );
          NodeAssert.deepEqual(github.writes, [], `${left}/${kind}`);
        });
  },
);

NodeTest.test("a damaged staged manifest beside a valid latest.json is replaced by itself", () =>
  withFixture(({ build, publish }) => {
    const github = fakeGitHub();
    publish(github, build(OLD));
    github.put("latest.next.json", "not json");
    NodeAssert.equal(publish(github, build(NEW)), "published");
    NodeAssert.equal(github.manifest().versionCode, NEW);
    NodeAssert.ok(!github.asset("latest.next.json"));
  }),
);

NodeTest.test("a staged upload asks for a rerun only beside a valid latest.json", () =>
  withFixture(({ build, publish }) => {
    const spoiledUpload = (spoilLive) => {
      const github = fakeGitHub();
      publish(github, build(OLD));
      const flaky = after(github, uploadOf("latest.next.json"), () => {
        github.put("latest.next.json", "not json");
        spoilLive(github);
      });
      github.writes.length = 0;
      return { github, text: refusal(() => publish(flaky, build(NEW))) };
    };

    const { github, text } = spoiledUpload(() => {});
    NodeAssert.match(text, /latest\.next\.json.*原样重跑/);
    NodeAssert.doesNotMatch(text, /删掉/);
    NodeAssert.ok(!github.writes.includes("delete:latest.json"));
    NodeAssert.equal(github.manifest().versionCode, OLD);
    github.writes.length = 0;
    NodeAssert.equal(publish(github, build(NEW)), "published");
    NodeAssert.equal(github.manifest().versionCode, NEW);
    NodeAssert.deepEqual(github.writes, [
      "delete:latest.next.json",
      "upload:latest.next.json",
      "delete:latest.json",
      "rename:latest.next.json>latest.json",
    ]);

    for (const spoilLive of [
      (spoiled) => spoiled.remove("latest.json"),
      (spoiled) => spoiled.put("latest.json", "not json"),
    ]) {
      const other = spoiledUpload(spoilLive).text;
      NodeAssert.match(other, /在 GitHub 删掉/);
      NodeAssert.doesNotMatch(other, /原样重跑/);
    }
  }),
);

NodeTest.test("a failed upload says what actually unblocks it", () =>
  withFixture(({ build, publish }) => {
    const name = `yuezhan-${NEW}.apk`;
    const released = () => {
      const github = fakeGitHub();
      publish(github, build(OLD));
      return github;
    };
    const manual = (text) => {
      NodeAssert.match(text, /在 GitHub 删掉/);
      NodeAssert.doesNotMatch(text, /原样重跑/);
    };

    // 半截资产：重跑确实能好。
    const half = released();
    const apkDir = build(NEW);
    const partial = after(half, uploadOf(name), () => (half.asset(name).state = "starter"));
    NodeAssert.match(
      refusal(() => publish(partial, apkDir)),
      /原样重跑/,
    );
    NodeAssert.equal(publish(half, apkDir), "published");

    // 传完但内容不对：重跑仍拒绝，须人删掉。
    const wrong = released();
    build(NEW);
    const damaged = after(wrong, uploadOf(name), () => wrong.put(name, "apk damaged"));
    manual(refusal(() => publish(damaged, apkDir)));
    manual(refusal(() => publish(wrong, apkDir)));
    NodeAssert.equal(wrong.manifest().versionCode, OLD);
    wrong.remove(name);
    NodeAssert.equal(publish(wrong, apkDir), "published");
  }),
);

NodeTest.test("a damaged staged manifest is reported, left alone, and recoverable", () =>
  withFixture(({ build, publish }) => {
    const reported = (github, apkDir, asset) => {
      github.writes.length = 0;
      const text = refusal(() => publish(github, apkDir));
      NodeAssert.match(text, new RegExp(`${asset.replaceAll(".", "\\.")}.*在 GitHub 删掉`));
      NodeAssert.deepEqual(github.writes, []);
      github.remove(asset);
    };

    const apkDir = build(NEW);
    const draft = fakeGitHub();
    const garbled = after(draft, uploadOf("latest.next.json"), () =>
      draft.put("latest.next.json", '{"file"'),
    );
    const first = refusal(() => publish(garbled, apkDir));
    NodeAssert.match(first, /在 GitHub 删掉/);
    NodeAssert.doesNotMatch(first, /原样重跑/);
    reported(draft, apkDir, "latest.next.json");
    NodeAssert.equal(publish(draft, apkDir), "published");

    // 旧清单已删、暂存清单又坏掉；意图文件损坏同理。
    const gone = fakeGitHub();
    publish(gone, build(OLD));
    build(NEW);
    gone.failAt(2, true);
    NodeAssert.throws(() => publish(gone, apkDir), /injected/);
    gone.put("latest.next.json", "not json");
    reported(gone, apkDir, "latest.next.json");
    NodeAssert.equal(publish(gone, apkDir), "published");
    gone.put("rollback.json", "null");
    reported(gone, apkDir, "rollback.json");
  }),
);

NodeTest.test("rollback re-verifies the downloaded APK and writes nothing when it fails", () =>
  withFixture(({ roll, released }) => {
    const fake = released();
    fake.put(`yuezhan-${OLD}.apk`, "not an APK");
    NodeAssert.equal(fake.asset(`yuezhan-${OLD}.apk`).size, 10);
    NodeAssert.throws(() => roll(fake, OLD), /not a valid APK/);
    NodeAssert.throws(() => roll(fake, OLD, { execute: false }), /not a valid APK/);

    const corrupted = released();
    corrupted.asset(`yuezhan-${OLD}.apk`).digest = `sha256:${"0".repeat(64)}`;
    NodeAssert.throws(() => roll(corrupted, OLD), /大小或摘要不符/);

    const wrongVersion = released();
    wrongVersion.put(`yuezhan-${OLD}.apk`, `apk ${OLD - 1}`);
    NodeAssert.throws(() => roll(wrongVersion, OLD), /versionCode/);

    const unsigned = released();
    for (const [over, message] of [
      [{ label: "T3 Code" }, /应用名称/],
      [{ name: "com.t3tools.t3code.dev" }, /包名/],
      [{ extra: "application-debuggable" }, /调试包/],
      [{ cert: "0".repeat(64) }, /签名/],
      [{ abis: "'x86_64'" }, /ABI/],
    ])
      NodeAssert.throws(() => roll(unsigned, OLD, { over }), message);

    for (const github of [fake, corrupted, wrongVersion, unsigned]) {
      NodeAssert.deepEqual(github.writes, []);
      NodeAssert.equal(github.manifest().versionCode, NEW);
    }
  }),
);

NodeTest.test("rollback accepts packages published under the old app names", () =>
  withFixture(({ roll, released }) => {
    for (const label of ["月栈", "Yuezhan"]) {
      const github = released();
      roll(github, OLD, { over: { label } });
      NodeAssert.equal(github.manifest().versionCode, OLD);
    }
  }),
);

NodeTest.test("rollback keeps old packages, withdraws newer ones and stays rolled back", () =>
  withFixture(({ build, publish, roll, released }) => {
    const github = released();
    const desktop = JSON.stringify(github.releases[0]);
    NodeAssert.throws(() => roll(github, NEXT), /可回滚/);
    NodeAssert.equal(roll(github, OLD), "rolled-back");
    NodeAssert.deepEqual(github.writes, [
      "upload:rollback.json",
      "upload:latest.next.json",
      "delete:latest.json",
      "rename:latest.next.json>latest.json",
      `rename:yuezhan-${NEW}.apk>withdrawn-yuezhan-${NEW}.apk`,
      "delete:rollback.json",
    ]);
    NodeAssert.equal(github.manifest().versionCode, OLD);
    NodeAssert.deepEqual(github.names(), [
      "latest.json",
      `withdrawn-yuezhan-${NEW}.apk`,
      `yuezhan-${OLD}.apk`,
    ]);
    NodeAssert.throws(() => roll(github, NEW), /可回滚/);

    github.writes.length = 0;
    NodeAssert.equal(publish(github, build(NEW)), "withdrawn");
    NodeAssert.deepEqual(github.writes, []);
    NodeAssert.equal(publish(github, build(NEXT)), "published");
    NodeAssert.equal(github.manifest().versionCode, NEXT);
    NodeAssert.equal(JSON.stringify(github.releases[0]), desktop);
  }),
);

NodeTest.test("rollback interrupted at any write is finished by the daily run", () => {
  for (let index = 0; index < 6; index++) {
    for (const applied of [false, true]) {
      withFixture(({ build, publish, roll, released }) => {
        const at = `${index}/${applied}`;
        const github = released();
        const bad = build(NEW);
        github.failAt(index, applied);
        NodeAssert.throws(() => roll(github, OLD), /injected/, at);
        github.writes.length = 0;
        const daily = publish(github, bad);
        // 意图没传上去时回滚等于没开始：线上不变，由人重跑回滚。
        if (index === 0 && !applied) {
          NodeAssert.equal(daily, "current", at);
          NodeAssert.deepEqual(github.writes, []);
          roll(github, OLD);
        } else {
          NodeAssert.equal(daily, index === 5 && applied ? "withdrawn" : "rolled-back", at);
        }
        NodeAssert.ok(!github.writes.includes(`upload:yuezhan-${NEW}.apk`), at);
        NodeAssert.equal(github.manifest().versionCode, OLD, at);
        NodeAssert.deepEqual(
          github.names(),
          ["latest.json", `withdrawn-yuezhan-${NEW}.apk`, `yuezhan-${OLD}.apk`],
          at,
        );
        github.writes.length = 0;
        NodeAssert.equal(publish(github, bad), "withdrawn", at);
        NodeAssert.deepEqual(github.writes, []);
      });
    }
  }
});

NodeTest.test("a half-uploaded rollback intent is replaced on rerun", () =>
  withFixture(({ roll, released }) => {
    const github = released();
    github.failOn("upload:rollback.json", () =>
      github.android().assets.push({ id: 7, name: "rollback.json", state: "starter", size: 0 }),
    );
    NodeAssert.throws(() => roll(github, OLD), /injected/);
    NodeAssert.equal(github.manifest().versionCode, NEW);
    NodeAssert.equal(roll(github, OLD), "rolled-back");
    NodeAssert.ok(!github.asset("rollback.json"));
  }),
);

NodeTest.test("gh is pinned to github.com whatever the environment says", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "apk-release-gh-"));
  const before = { PATH: process.env.PATH, GH_HOST: process.env.GH_HOST };
  try {
    NodeFS.writeFileSync(NodePath.join(root, "gh"), '#!/bin/sh\nprintf "%s %s" "$GH_HOST" "$*"\n', {
      mode: 0o755,
    });
    process.env.PATH = `${root}:${before.PATH}`;
    process.env.GH_HOST = "ghe.example.com";
    NodeAssert.equal(runGh("api", "x"), "github.com api x");
  } finally {
    process.env.PATH = before.PATH;
    if (before.GH_HOST === undefined) delete process.env.GH_HOST;
    else process.env.GH_HOST = before.GH_HOST;
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
