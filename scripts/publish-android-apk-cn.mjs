#!/usr/bin/env node
// J3 Code 安卓公开发版：把每日自动出包、M3 签名的正式 APK 发到发版仓的 android-latest 预发布。
// 默认只预演（只读）；--execute 才写 GitHub。做法与回滚见 fork-notes/release-pipeline.md「安卓公开发版」。
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { fileIdentity, readJson, sha256 } from "./release-source-cn.mjs";

const REPO = "jieyuexing/t3code-cn-build";
const SOURCE_REPO = "jieyuexing/t3code-cn";
const TAG = "android-latest";
const TITLE = "J3 Code 安卓版（非官方）";
const PACKAGE = "com.t3tools.t3code";
// 后两个是 2026-12-28 前的旧名：回滚要按同一标准重验旧包。
const APP_LABELS = new Set(["J3 Code", "月栈", "Yuezhan"]);
// M3 正式签名证书的公开指纹。换签名会让已装用户无法覆盖安装。
export const CERT_SHA256 = "fac12e6527370c22b0a8ba820d0f188b8c98d064916d0cf523fa721e5360337a";
const MANIFEST = "latest.json";
// 新清单先以此名传上去，核对后改名顶替 latest.json。
const STAGED = "latest.next.json";
// 回滚意图：内容是目标清单，回滚做完即删。
const INTENT = "rollback.json";
const APK_ASSET = /^yuezhan-(\d+)\.apk$/;
const apkName = (versionCode) => `yuezhan-${versionCode}.apk`;
const withdrawnName = (name) => `withdrawn-${name}`;
const manifestFor = (versionCode, { bytes, sha256: hash }) => ({
  file: apkName(versionCode),
  versionCode,
  size: bytes,
  sha256: hash,
});
const manifestText = (manifest) => `${JSON.stringify(manifest)}\n`;
const textIdentity = (text) => ({ bytes: Buffer.byteLength(text), sha256: sha256(text) });
const matches = (asset, { bytes, sha256: hash }) =>
  asset?.state === "uploaded" && asset.size === bytes && asset.digest === `sha256:${hash}`;
const assetApi = (asset) => `repos/${REPO}/releases/assets/${asset.id}`;
const versionOf = (asset) => Number(APK_ASSET.exec(asset.name)?.[1]);

/** 只认每日出包写的顶层 latest.json 所指的包，文件名末尾带 versionCode 与源码短提交。 */
export function localCandidate(apkDir) {
  const { file, versionCode } = readJson(NodePath.join(apkDir, MANIFEST));
  const match = /^[\w.+-]+-(\d+)-([0-9a-f]{7,40})\.apk$/.exec(typeof file === "string" ? file : "");
  if (!match || !Number.isSafeInteger(versionCode) || Number(match[1]) !== versionCode)
    throw new Error(`出包清单的文件名与 versionCode 不成对：${file} / ${versionCode}`);
  const path = NodeFS.realpathSync(NodePath.join(apkDir, file));
  if (path.split(NodePath.sep).includes("trial")) throw new Error("拒绝试用包目录 trial/");
  return { path, versionCode, shortCommit: match[2] };
}

// 出包脚本只在干净工作树上写这份记录；摘要对不上说明包被换过或拷错。
function recordedCommit(path, shortCommit, hash) {
  const file = `${path}.source.json`;
  const record = NodeFS.existsSync(file) ? readJson(file) : {};
  if (
    record.sha256 !== hash ||
    !/^[0-9a-f]{40}$/.test(record.commit) ||
    !record.commit.startsWith(shortCommit)
  )
    throw new Error(
      `没有与这个包对得上的出包来源记录 ${NodePath.basename(file)}，请从干净的 main 重新出包`,
    );
  return record.commit;
}

/** `aapt dump badging` 与 `apksigner verify --print-certs` 的输出里所有不合格项。 */
export function apkProblems({ badging, signature }, versionCode) {
  const field = (name) => new RegExp(`^package:.*? ${name}='([^']*)'`, "m").exec(badging)?.[1];
  const labels = [...badging.matchAll(/^application-label(?:-[^:]+)?:'(.*)'\r?$/gm)].map(
    (m) => m[1],
  );
  const signers = [
    ...signature.matchAll(/^(?!Source Stamp).*certificate SHA-256 digest: ([0-9a-f]{64})\s*$/gm),
  ].map((m) => m[1]);
  const abis = /^native-code: (.*?)\r?$/m.exec(badging)?.[1];
  const problems = [];
  if (field("name") !== PACKAGE) problems.push(`包名是 ${field("name")}，应为 ${PACKAGE}`);
  if (labels.length === 0 || !labels.every((label) => APP_LABELS.has(label)))
    problems.push(
      `应用名称是 ${[...new Set(labels)].join("、")}，应为 J3 Code（或旧名月栈、Yuezhan）`,
    );
  if (field("versionCode") !== String(versionCode))
    problems.push(`APK versionCode ${field("versionCode")} 与出包清单 ${versionCode} 不符`);
  if (/^application-debuggable|^testOnly=/m.test(badging)) problems.push("是调试包或测试包");
  if (abis !== "'arm64-v8a'") problems.push(`ABI 是 ${abis}，应只有 arm64-v8a`);
  if (signers.length === 0 || signers.some((digest) => digest !== CERT_SHA256))
    problems.push("签名不是正式发版证书");
  return problems;
}

function assertReleasable(report, versionCode, name) {
  const problems = apkProblems(report, versionCode);
  if (problems.length) throw new Error(`拒绝发布 ${name}：${problems.join("；")}`);
}

// 只有预发布不会占用桌面端下载依赖的 releases/latest；草稿只续本脚本建的那种。
function findRelease(gh) {
  const found = JSON.parse(
    gh("api", `repos/${REPO}/releases?per_page=100`, "--paginate", "--slurp"),
  )
    .flat()
    .filter((release) => release.tag_name === TAG);
  if (found.length > 1) throw new Error(`${TAG} 有多个 Release`);
  const release = found[0];
  if (
    release &&
    (!release.prerelease || release.immutable || (release.draft && release.name !== TITLE))
  )
    throw new Error(`${TAG} 必须是可改资产的预发布或本脚本建的草稿，现状不符，请人工检查`);
  return release;
}

function listAssets(gh, release) {
  if (!release) return new Map();
  const pages = JSON.parse(
    gh("api", `repos/${REPO}/releases/${release.id}/assets?per_page=100`, "--paginate", "--slurp"),
  );
  return new Map(pages.flat().map((asset) => [asset.name, asset]));
}

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

function readManifest(gh, asset) {
  if (asset?.state !== "uploaded") return undefined;
  const manifest = parseJson(gh("api", "-H", "Accept: application/octet-stream", assetApi(asset)));
  if (
    !Number.isSafeInteger(manifest?.versionCode) ||
    manifest.file !== apkName(manifest.versionCode) ||
    !Number.isSafeInteger(manifest.size) ||
    !/^[0-9a-f]{64}$/.test(manifest.sha256)
  )
    throw new Error(
      `远端 ${asset.name} 已上传但不是合格清单；脚本不覆盖不删除，请核对后在 GitHub 删掉它再重跑`,
    );
  return manifest;
}

function assertServed(assets, manifest) {
  const identity = { bytes: manifest.size, sha256: manifest.sha256 };
  if (!matches(assets.get(manifest.file), identity))
    throw new Error(`远端 ${manifest.file} 缺失或内容与清单不符，请人工检查`);
}

const draftBlocked = (problem) =>
  new Error(`草稿未公开：${problem}。脚本不删文件，请在 GitHub 核对后删掉它们或整个草稿再重跑`);

// 公开即对客户端可见：草稿里须恰好是 APK 与清单两项，且状态、大小、摘要都对。
function assertPublishable(assets, manifest) {
  const expected = new Map([
    [manifest.file, { bytes: manifest.size, sha256: manifest.sha256 }],
    [MANIFEST, textIdentity(manifestText(manifest))],
  ]);
  const extra = [...assets.keys()].filter((name) => !expected.has(name));
  const bad = [...expected.keys()].filter((name) => !matches(assets.get(name), expected.get(name)));
  if (extra.length) throw draftBlocked(`多余资产 ${extra.join("、")}`);
  if (bad.length) throw draftBlocked(`缺失或不合格 ${bad.join("、")}`);
}

// 公开版的现用清单仍合格时，下次换清单会自动替换坏掉的暂存清单。
function hasLiveManifest(gh, release) {
  if (release.draft) return false;
  try {
    return readManifest(gh, listAssets(gh, release).get(MANIFEST)) !== undefined;
  } catch {
    return false;
  }
}

// 同名且内容一致就复用；上传中断留下的半截资产删掉重传；内容不同只允许换掉暂存清单。
function ensureAsset(gh, release, file, identity, replaceable) {
  const name = NodePath.basename(file);
  const existing = listAssets(gh, release).get(name);
  if (matches(existing, identity)) return existing;
  if (existing) {
    if (existing.state === "uploaded" && !replaceable)
      throw new Error(`远端已有同名但内容不同的 ${name}，拒绝覆盖`);
    gh("api", "-X", "DELETE", assetApi(existing));
  }
  gh("release", "upload", TAG, file, "-R", REPO);
  const uploaded = listAssets(gh, release).get(name);
  if (uploaded?.state !== "uploaded")
    throw new Error(`${name} 没传完整；原样重跑会删掉半截资产重传`);
  if (!matches(uploaded, identity)) {
    const fix =
      name === STAGED && hasLiveManifest(gh, release)
        ? `现用 ${MANIFEST} 仍可读取，原样重跑会自动替换暂存清单`
        : "请在 GitHub 删掉这个资产再重跑";
    throw new Error(`上传后核对不符：${name} 传完了但内容不对；${fix}`);
  }
  return uploaded;
}

// GitHub 不能原子覆盖同名资产。改名远快于重传，删旧与改名之间失败时重跑会复用暂存清单。
function switchManifest(gh, release, manifest, scratch) {
  const text = manifestText(manifest);
  const identity = textIdentity(text);
  if (matches(listAssets(gh, release).get(MANIFEST), identity)) return;
  const file = NodePath.join(scratch, STAGED);
  NodeFS.writeFileSync(file, text);
  const staged = ensureAsset(gh, release, file, identity, true);
  const live = listAssets(gh, release).get(MANIFEST);
  if (live) gh("api", "-X", "DELETE", assetApi(live));
  gh("api", "-X", "PATCH", assetApi(staged), "-f", `name=${MANIFEST}`);
  if (!matches(listAssets(gh, release).get(MANIFEST), identity))
    throw new Error(`切换后 ${MANIFEST} 核对不符；请在 GitHub 核对它的内容后再重跑`);
}

// 先换清单、后撤新版，任何一步中断时现用清单指向的包都还在；意图最后删。
function finishRollback(gh, release, manifest, scratch) {
  const assets = listAssets(gh, release);
  assertServed(assets, manifest);
  switchManifest(gh, release, manifest, scratch);
  for (const asset of assets.values())
    if (asset.state === "uploaded" && versionOf(asset) > manifest.versionCode)
      gh("api", "-X", "PATCH", assetApi(asset), "-f", `name=${withdrawnName(asset.name)}`);
  gh("api", "-X", "DELETE", assetApi(assets.get(INTENT)));
}

// 意图和暂存清单都是核验通过后才上传的，所以补做时不依赖本机这次的包。
function unfinished(gh, release) {
  if (!release || release.draft) return {};
  const assets = listAssets(gh, release);
  const rollbackTo = readManifest(gh, assets.get(INTENT));
  if (rollbackTo) return { rollbackTo };
  return { resume: assets.has(MANIFEST) ? undefined : readManifest(gh, assets.get(STAGED)) };
}

export function publish({ apkDir, execute, notesFile, gh, inspect, scratch, log = console.log }) {
  let release = findRelease(gh);
  const { rollbackTo, resume } = unfinished(gh, release);
  const pending = rollbackTo ?? resume;
  if (pending && !execute) {
    assertServed(listAssets(gh, release), pending);
    log(
      `[apk-release] 预演通过，未写远端。本次只补做未完成的${rollbackTo ? "回滚" : "清单切换"}到 ${pending.versionCode}`,
    );
    return "planned";
  }
  if (rollbackTo) {
    finishRollback(gh, release, rollbackTo, scratch);
    log(`[apk-release] 已补做回滚到 ${rollbackTo.versionCode}`);
    return "rolled-back";
  }
  if (resume) {
    assertServed(listAssets(gh, release), resume);
    switchManifest(gh, release, resume, scratch);
    log(`[apk-release] 已补完清单切换到 ${resume.versionCode}；新包下次运行再发`);
    return "resumed";
  }

  const { path, versionCode, shortCommit } = localCandidate(apkDir);
  // 验的和传的是同一份副本，出包目录同时换包也不影响。
  const copy = NodePath.join(scratch, apkName(versionCode));
  NodeFS.copyFileSync(path, copy, NodeFS.constants.COPYFILE_FICLONE);
  assertReleasable(inspect(copy), versionCode, NodePath.basename(path));
  const identity = fileIdentity(copy);
  const commit = recordedCommit(path, shortCommit, identity.sha256);
  const assertMainHead = () => {
    const status = gh(
      "api",
      `repos/${SOURCE_REPO}/compare/${commit}...main`,
      "--jq",
      ".status",
    ).trim();
    if (status !== "identical")
      throw new Error(
        `提交 ${commit} 不是远端 main 当前提交（compare 结果 ${status}），请用最新 main 重新出包`,
      );
  };
  assertMainHead();

  const manifest = manifestFor(versionCode, identity);
  const assets = listAssets(gh, release);
  if (assets.has(withdrawnName(apkName(versionCode)))) {
    log(`[apk-release] ${versionCode} 已撤回，跳过；修复后出更高 versionCode 的包`);
    return "withdrawn";
  }
  if (release?.draft) {
    const ours = [apkName(versionCode), MANIFEST];
    // 暂存清单只在换清单途中存在；latest.json 已到位还留着它就是多余的。
    if (!matches(assets.get(MANIFEST), textIdentity(manifestText(manifest)))) ours.push(STAGED);
    const extra = [...assets.keys()].filter((name) => !ours.includes(name));
    if (extra.length) throw draftBlocked(`多余资产 ${extra.join("、")}`);
  }
  const live = readManifest(gh, assets.get(MANIFEST));
  const known = live ?? readManifest(gh, assets.get(STAGED));
  if (known && known.versionCode > versionCode)
    throw new Error(`远端清单已是更新的 ${known.versionCode}，拒绝回退到 ${versionCode}`);
  const remoteApk = assets.get(apkName(versionCode));
  const listedOther = known?.versionCode === versionCode && known.sha256 !== identity.sha256;
  const uploadedOther = remoteApk?.state === "uploaded" && !matches(remoteApk, identity);
  // 草稿里的旧 APK 会被算作多余资产，换更高版本号也公开不了。
  if (release?.draft && (listedOther || uploadedOther))
    throw draftBlocked(`versionCode ${versionCode} 在草稿里的内容与本机这次的包不同`);
  if (listedOther)
    throw new Error(`versionCode ${versionCode} 的清单已指向不同内容，拒绝覆盖；请出更高版本`);
  if (uploadedOther)
    throw new Error(
      `远端已传完的 ${apkName(versionCode)} 与本机这次的包是不同内容，拒绝覆盖。若是上次传坏或误传的，请在 GitHub 删掉它再重跑；否则请出更高版本`,
    );
  const isPublic = release && !release.draft;
  if (
    isPublic &&
    live &&
    manifestText(live) === manifestText(manifest) &&
    matches(remoteApk, identity)
  ) {
    log(`[apk-release] ${versionCode} 已是远端最新，无需操作`);
    return "current";
  }
  if (!execute) {
    const plan = [
      release ? "" : `创建 ${TAG} 草稿`,
      matches(remoteApk, identity) ? "" : `上传 ${apkName(versionCode)}`,
      `清单切到 ${manifestText(manifest).trim()}`,
      isPublic ? "" : "公开草稿（须传 --notes-file）",
    ];
    log(`[apk-release] 预演通过，未写远端。将要：${plan.filter(Boolean).join("；")}`);
    return "planned";
  }

  if (!isPublic && !notesFile) throw new Error("首次公开须传 --notes-file（公开说明由人定稿）");
  const notes = notesFile && `body=@${NodePath.resolve(notesFile)}`;
  release ??= JSON.parse(
    gh(
      "api",
      `repos/${REPO}/releases`,
      "-f",
      `tag_name=${TAG}`,
      "-f",
      `name=${TITLE}`,
      "-F",
      notes,
      "-F",
      "draft=true",
      "-F",
      "prerelease=true",
      "-f",
      "make_latest=false",
    ),
  );
  ensureAsset(gh, release, copy, identity, false);
  // 上传耗时长，换清单（草稿则是公开）前再核一次。
  assertMainHead();
  switchManifest(gh, release, manifest, scratch);
  if (release.draft) {
    assertPublishable(listAssets(gh, release), manifest);
    gh(
      "api",
      "-X",
      "PATCH",
      `repos/${REPO}/releases/${release.id}`,
      "-F",
      notes,
      "-F",
      "draft=false",
      "-F",
      "prerelease=true",
      "-f",
      "make_latest=false",
    );
  }
  log(
    `[apk-release] 已发布 ${versionCode}：https://github.com/${REPO}/releases/download/${TAG}/${MANIFEST}`,
  );
  return "published";
}

/** 按发版标准重验目标包，记下回滚意图，换清单，再把更新的包改名撤回。 */
export function rollback({ target, execute, gh, inspect, scratch, log = console.log }) {
  const release = findRelease(gh);
  if (!release || release.draft) throw new Error(`还没有公开的 ${TAG}，无可回滚`);
  const assets = listAssets(gh, release);
  const apk = assets.get(apkName(target));
  if (apk?.state !== "uploaded") throw new Error(`远端没有可回滚到的 ${apkName(target)}`);
  const current = readManifest(gh, assets.get(MANIFEST)) ?? readManifest(gh, assets.get(STAGED));
  if (current && target > current.versionCode)
    throw new Error(`回滚目标 ${target} 比现行 ${current.versionCode} 新`);
  // 远端的文件名和摘要证明不了它是能装的正式包，下载回来重验。
  const file = NodePath.join(scratch, apkName(target));
  gh("release", "download", TAG, "-R", REPO, "--pattern", apkName(target), "--output", file);
  const identity = fileIdentity(file);
  if (!matches(apk, identity))
    throw new Error(`下载的 ${apkName(target)} 与远端记录的大小或摘要不符`);
  assertReleasable(inspect(file), target, apkName(target));
  const manifest = manifestFor(target, identity);
  if (!execute) {
    const newer = [...assets.keys()].filter((name) => versionOf({ name }) > target);
    log(
      `[apk-release] 预演通过，未写远端。将要：清单切到 ${target}；撤回 ${newer.join("、") || "（无）"}`,
    );
    return "planned";
  }
  const intent = NodePath.join(scratch, INTENT);
  NodeFS.writeFileSync(intent, manifestText(manifest));
  ensureAsset(gh, release, intent, fileIdentity(intent), true);
  finishRollback(gh, release, manifest, scratch);
  log(`[apk-release] 已回滚到 ${target}`);
  return "rolled-back";
}

function inspector() {
  const sdk = process.env.ANDROID_HOME ?? NodePath.join(NodeOS.homedir(), "Library/Android/sdk");
  const version = NodeFS.readdirSync(NodePath.join(sdk, "build-tools"))
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  if (!version) throw new Error(`找不到 Android build-tools：${sdk}`);
  const java = process.env.T3CODE_ANDROID_JAVA_HOME ?? "/opt/homebrew/opt/openjdk@17";
  const env = { ...process.env, JAVA_HOME: java, PATH: `${java}/bin:${process.env.PATH}` };
  const run = (tool, ...args) =>
    NodeChildProcess.execFileSync(NodePath.join(sdk, "build-tools", version, tool), args, {
      encoding: "utf8",
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
  return (apk) => ({
    badging: run("aapt", "dump", "badging", apk),
    signature: run("apksigner", "verify", "--print-certs", apk),
  });
}

// 本脚本不读令牌：认证与代理沿用本机 GitHub CLI 的登录和当前环境，主机固定为 github.com。
export const runGh = (...args) =>
  NodeChildProcess.execFileSync("gh", args, {
    encoding: "utf8",
    env: { ...process.env, GH_HOST: "github.com" },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30 * 60_000,
  });

export function main(args = process.argv.slice(2), { gh = runGh, inspect, log } = {}) {
  const { values } = NodeUtil.parseArgs({
    args,
    options: {
      "apk-dir": { type: "string" },
      rollback: { type: "string" },
      "notes-file": { type: "string" },
      execute: { type: "boolean", default: false },
    },
  });
  const apkDir = values["apk-dir"];
  if ((apkDir === undefined) === (values.rollback === undefined))
    throw new Error(
      "用法：publish-android-apk-cn.mjs (--apk-dir <出包目录> [--notes-file <说明>] | --rollback <versionCode>) [--execute]",
    );
  if (values.rollback !== undefined && !/^[1-9]\d*$/.test(values.rollback))
    throw new Error("--rollback 要传 versionCode 数字");
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "apk-release-"));
  try {
    const common = { execute: values.execute, gh, scratch, log, inspect: inspect ?? inspector() };
    return apkDir === undefined
      ? rollback({ ...common, target: Number(values.rollback) })
      : publish({ ...common, apkDir, notesFile: values["notes-file"] });
  } finally {
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) main();
