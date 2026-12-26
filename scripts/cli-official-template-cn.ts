// oxlint-disable effecttsgo/node-builtin-import -- 解包前同步核对 Git 基线、归档文件和字节摘要，依赖 Node 文件系统和子进程。
// cn 版 CLI 包复用官方 Release 的原生闭包：校验官方模板、解出 node_modules/resource-monitor/lib，并记录来源。
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fromYaml } from "@t3tools/shared/schemaYaml";

import { cliArchiveFileName, cliArchiveStem } from "./build-cli-archive.ts";
import { wslRuntimeArchiveStem } from "./build-desktop-artifact.ts";
import { windowsSystemTar } from "./lib/windows-tar.ts";

type CliPlatform = Parameters<typeof cliArchiveStem>[1];
type CliArch = Parameters<typeof cliArchiveStem>[2];

// 仅在服务端运行包依赖闭包、构建配置和外部包清单与官方 nightly 一致时复用官方闭包。
const officialBaselinePaths = [
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "patches",
  "scripts/lib/cli-external-packages.ts",
];
const verbatimBaselinePaths = ["scripts/lib/cli-external-packages.ts"];
const WORKSPACE_INSTALL_KEYS = [
  "packages",
  "allowBuilds",
  "onlyBuiltDependencies",
  "ignoredBuiltDependencies",
  "neverBuiltDependencies",
  "overrides",
  "packageExtensions",
  "patchedDependencies",
  "strictPeerDependencies",
  "peerDependencyRules",
  "publicHoistPattern",
  "hoistPattern",
  "shamefullyHoist",
  "nodeLinker",
  "hoist",
  "symlink",
  "supportedArchitectures",
] as const;
const MAX_CLOSURE_DIFF_ITEMS = 20;
const decodeUnknownYaml = Schema.decodeUnknownSync(fromYaml(Schema.Unknown));

function parseYamlDocuments(yamlText: string): unknown[] {
  const chunks = yamlText
    .split(/^(?:---|\.\.\.)[ \t]*(?:#.*)?\r?$/m)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
  return chunks.map((chunk) => decodeUnknownYaml(chunk));
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toPackageVersionKey(snapshotKey: string): string {
  const atIndex = snapshotKey.indexOf("@", 1);
  if (atIndex === -1) return snapshotKey;
  const peerStart = snapshotKey.indexOf("(", atIndex);
  return peerStart === -1 ? snapshotKey : snapshotKey.slice(0, peerStart);
}

function toPackageName(pkgVersionKey: string): string {
  const atIndex = pkgVersionKey.indexOf("@", 1);
  return atIndex === -1 ? pkgVersionKey : pkgVersionKey.slice(0, atIndex);
}

function resolveSnapshotKey(
  depName: string,
  version: string,
  snapshots: UnknownRecord,
): string | undefined {
  const cleanVersion = version.startsWith("npm:") ? version.slice("npm:".length) : version;
  const candidate = `${depName}@${cleanVersion}`;
  if (candidate in snapshots) return candidate;
  if (cleanVersion in snapshots) return cleanVersion;
  if (version in snapshots) return version;
  return undefined;
}

function extractServerRuntimeClosure(lockfileText: string) {
  const docs = parseYamlDocuments(lockfileText);
  const doc = docs.find(
    (entry): entry is UnknownRecord =>
      isRecord(entry) && isRecord(entry.importers) && isRecord(entry.importers["apps/server"]),
  );
  if (!doc || !isRecord(doc.importers)) {
    throw new Error("Official dependency baseline mismatch: missing apps/server in pnpm-lock.yaml");
  }
  const importers = doc.importers;
  const snapshots = isRecord(doc.snapshots) ? doc.snapshots : {};
  const packages = isRecord(doc.packages) ? doc.packages : {};

  const visitedImporters = new Set<string>();
  const importerQueue = ["apps/server"];
  const visitedSnapshots = new Set<string>();
  const snapshotQueue: string[] = [];
  const directPackageKeys = new Set<string>();
  const directPackageNames = new Set<string>();
  const catalogRefs = new Set<string>();

  while (importerQueue.length > 0) {
    const importerPath = importerQueue.shift()!;
    if (visitedImporters.has(importerPath)) continue;
    visitedImporters.add(importerPath);
    const importer = importers[importerPath];
    if (!isRecord(importer)) {
      throw new Error(
        `Official dependency baseline mismatch: missing lockfile importer ${importerPath}`,
      );
    }
    for (const section of ["dependencies", "optionalDependencies"] as const) {
      const deps = importer[section];
      if (!isRecord(deps)) continue;
      for (const [depName, rawEntry] of Object.entries(deps)) {
        const specifier =
          isRecord(rawEntry) && typeof rawEntry.specifier === "string"
            ? rawEntry.specifier
            : undefined;
        const version =
          typeof rawEntry === "string"
            ? rawEntry
            : isRecord(rawEntry) && typeof rawEntry.version === "string"
              ? rawEntry.version
              : undefined;
        if (!version) continue;
        if (specifier?.startsWith("catalog:")) {
          const catalogName = specifier.slice("catalog:".length) || "default";
          catalogRefs.add(`${catalogName}\0${depName}`);
        }
        if (version.startsWith("link:")) {
          const target = NodePath.posix.normalize(
            NodePath.posix.join(importerPath, version.slice("link:".length)),
          );
          if (!visitedImporters.has(target)) importerQueue.push(target);
          continue;
        }
        directPackageNames.add(depName);
        const snapshotKey = resolveSnapshotKey(depName, version, snapshots);
        if (snapshotKey) {
          snapshotQueue.push(snapshotKey);
        } else {
          const fallbackKey = toPackageVersionKey(`${depName}@${version}`);
          if (fallbackKey in packages) {
            directPackageKeys.add(fallbackKey);
          } else {
            throw new Error(
              `Official dependency baseline mismatch: missing snapshot for ${depName}@${version}`,
            );
          }
        }
      }
    }
  }

  while (snapshotQueue.length > 0) {
    const snapshotKey = snapshotQueue.shift()!;
    if (visitedSnapshots.has(snapshotKey)) continue;
    visitedSnapshots.add(snapshotKey);
    const snapshot = snapshots[snapshotKey];
    if (!isRecord(snapshot)) continue;
    for (const section of ["dependencies", "optionalDependencies"] as const) {
      const deps = snapshot[section];
      if (!isRecord(deps)) continue;
      for (const [depName, depVersion] of Object.entries(deps)) {
        if (typeof depVersion !== "string" || depVersion.startsWith("link:")) continue;
        const nextKey = resolveSnapshotKey(depName, depVersion, snapshots);
        if (nextKey) {
          if (!visitedSnapshots.has(nextKey)) snapshotQueue.push(nextKey);
        } else {
          const fallbackKey = toPackageVersionKey(`${depName}@${depVersion}`);
          if (fallbackKey in packages) {
            directPackageKeys.add(fallbackKey);
          } else {
            throw new Error(
              `Official dependency baseline mismatch: missing snapshot for ${depName}@${depVersion}`,
            );
          }
        }
      }
    }
  }

  const packageVersions = new Set<string>(directPackageKeys);
  const packageNames = new Set<string>(directPackageNames);
  for (const snapshotKey of visitedSnapshots) {
    const pkgVersionKey = toPackageVersionKey(snapshotKey);
    packageVersions.add(pkgVersionKey);
    packageNames.add(toPackageName(pkgVersionKey));
  }
  for (const key of directPackageKeys) packageNames.add(toPackageName(key));
  // 只有锁文件中实际安装、被移动端直接引用的确切版本才有资格单独核对。
  const mobile = importers["apps/mobile"];
  const mobileVersions = new Set<string>();
  if (isRecord(mobile) && isRecord(mobile.dependencies)) {
    for (const [name, entry] of Object.entries(mobile.dependencies)) {
      if (!isRecord(entry) || typeof entry.version !== "string") continue;
      const key = resolveSnapshotKey(name, entry.version, snapshots);
      if (!key) continue;
      const version = toPackageVersionKey(key);
      if (version in packages && toPackageName(version) === name) mobileVersions.add(version);
    }
  }
  return { packageVersions, packageNames, catalogRefs, mobileVersions };
}

function parseWorkspaceYaml(yamlText: string): UnknownRecord {
  const parsed = decodeUnknownYaml(yamlText);
  if (!isRecord(parsed)) {
    throw new Error("Official dependency baseline mismatch: invalid pnpm-workspace.yaml");
  }
  return parsed;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

function collectOverrideCatalogRefs(
  overrides: unknown,
  packageNames: ReadonlySet<string>,
  targetRefs: Set<string>,
) {
  if (!isRecord(overrides)) return;
  for (const [selector, spec] of Object.entries(overrides)) {
    if (typeof spec !== "string" || !spec.startsWith("catalog:")) continue;
    const leaf = selector.split(">").pop()?.trim() ?? selector;
    const targetName = toPackageName(leaf);
    if (!packageNames.has(targetName)) continue;
    const catalogName = spec.slice("catalog:".length) || "default";
    targetRefs.add(`${catalogName}\0${targetName}`);
  }
}

function selectReferencedCatalog(
  catalog: unknown,
  catalogName: string,
  packageNames: ReadonlySet<string>,
  catalogRefs: ReadonlySet<string>,
): UnknownRecord | undefined {
  if (!isRecord(catalog)) return undefined;
  const selected: UnknownRecord = {};
  for (const [pkgName, value] of Object.entries(catalog)) {
    if (
      catalogRefs.has(`${catalogName}\0${pkgName}`) ||
      (catalogName === "default" && packageNames.has(pkgName))
    ) {
      selected[pkgName] = value;
    }
  }
  return Object.keys(selected).length > 0 ? selected : undefined;
}

function selectReferencedCatalogs(
  catalogs: unknown,
  packageNames: ReadonlySet<string>,
  catalogRefs: ReadonlySet<string>,
): UnknownRecord | undefined {
  if (!isRecord(catalogs)) return undefined;
  const selected: UnknownRecord = {};
  for (const [catalogName, entries] of Object.entries(catalogs)) {
    const filtered = selectReferencedCatalog(entries, catalogName, packageNames, catalogRefs);
    if (filtered) selected[catalogName] = filtered;
  }
  return Object.keys(selected).length > 0 ? selected : undefined;
}

export function verifyDependencyBaseline(input: {
  tagLockfile: string;
  currentLockfile: string;
  tagWorkspace: string;
  currentWorkspace: string;
}) {
  const tagClosure = extractServerRuntimeClosure(input.tagLockfile);
  const currentClosure = extractServerRuntimeClosure(input.currentLockfile);

  const added = [...currentClosure.packageVersions]
    .filter((item) => !tagClosure.packageVersions.has(item))
    .sort();
  const removed = [...tagClosure.packageVersions]
    .filter((item) => !currentClosure.packageVersions.has(item))
    .sort();
  if (added.length > 0 || removed.length > 0) {
    const lines = [...added.map((item) => `+ ${item}`), ...removed.map((item) => `- ${item}`)];
    const shown = lines.slice(0, MAX_CLOSURE_DIFF_ITEMS);
    const extra = lines.length > shown.length ? ` (+${lines.length - shown.length} more)` : "";
    throw new Error(
      `Official dependency baseline mismatch: server production closure differs (${shown.join(", ")}${extra})`,
    );
  }

  const tagWs = parseWorkspaceYaml(input.tagWorkspace);
  const currentWs = parseWorkspaceYaml(input.currentWorkspace);
  const unionPackageNames = new Set([...tagClosure.packageNames, ...currentClosure.packageNames]);
  const unionCatalogRefs = new Set([...tagClosure.catalogRefs, ...currentClosure.catalogRefs]);
  collectOverrideCatalogRefs(tagWs.overrides, unionPackageNames, unionCatalogRefs);
  collectOverrideCatalogRefs(currentWs.overrides, unionPackageNames, unionCatalogRefs);

  const changedKeys: string[] = [];
  for (const key of WORKSPACE_INSTALL_KEYS) {
    if (!(key in tagWs) && !(key in currentWs)) continue;
    if (JSON.stringify(canonicalize(tagWs[key])) !== JSON.stringify(canonicalize(currentWs[key]))) {
      changedKeys.push(key);
    }
  }
  if ("catalog" in tagWs || "catalog" in currentWs) {
    const tagCatalog = selectReferencedCatalog(
      tagWs.catalog,
      "default",
      unionPackageNames,
      unionCatalogRefs,
    );
    const currentCatalog = selectReferencedCatalog(
      currentWs.catalog,
      "default",
      unionPackageNames,
      unionCatalogRefs,
    );
    if (JSON.stringify(canonicalize(tagCatalog)) !== JSON.stringify(canonicalize(currentCatalog))) {
      changedKeys.push("catalog");
    }
  }
  if ("catalogs" in tagWs || "catalogs" in currentWs) {
    const tagCatalogs = selectReferencedCatalogs(
      tagWs.catalogs,
      unionPackageNames,
      unionCatalogRefs,
    );
    const currentCatalogs = selectReferencedCatalogs(
      currentWs.catalogs,
      unionPackageNames,
      unionCatalogRefs,
    );
    if (
      JSON.stringify(canonicalize(tagCatalogs)) !== JSON.stringify(canonicalize(currentCatalogs))
    ) {
      changedKeys.push("catalogs");
    }
  }
  if (changedKeys.length > 0) {
    throw new Error(
      `Official dependency baseline mismatch: pnpm-workspace.yaml differs in ${changedKeys.join(", ")}`,
    );
  }
  return {
    serverPackageNames: unionPackageNames,
    patchedDependencies: tagWs.patchedDependencies,
    mobileVersions: new Set(
      [...tagClosure.mobileVersions].filter((key) => currentClosure.mobileVersions.has(key)),
    ),
  };
}

// 补丁整目录与官方 tag 一致；唯一例外是已登记补丁的内容差异，且所属包不在任一服务端闭包里（只属移动端）。
// 新增、删除、改名、未登记或无法确定归属的补丁一律拒绝。
export function verifyPatchBaseline(input: {
  changes: string;
  patchedDependencies: unknown;
  serverPackageNames: ReadonlySet<string>;
  mobileVersions: ReadonlySet<string>;
}) {
  const owners = new Map<string, string | null>();
  if (isRecord(input.patchedDependencies)) {
    for (const [key, file] of Object.entries(input.patchedDependencies)) {
      if (typeof file !== "string") continue;
      const path = NodePath.posix.normalize(file);
      owners.set(path, owners.has(path) ? null : key);
    }
  }
  for (const line of input.changes.split("\n").filter(Boolean)) {
    const [status, file] = line.split("\t");
    const owner = file ? owners.get(file) : undefined;
    if (
      status !== "M" ||
      !owner ||
      !input.mobileVersions.has(owner) ||
      input.serverPackageNames.has(toPackageName(owner))
    ) {
      throw new Error(`Official dependency baseline mismatch: patch differs (${line})`);
    }
  }
}
// 资源监控沿用官方二进制，不比源码：fork 加的整机读数（hostSystem／hostNetwork）在服务端按握手能力位降级。
const officialResourceMonitorPath = "native/resource-monitor";
const OfficialRelease = Schema.Struct({
  tag_name: Schema.String,
  html_url: Schema.String,
  assets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      size: Schema.Number,
      digest: Schema.String,
      browser_download_url: Schema.String,
    }),
  ),
});
const decodeOfficialRelease = Schema.decodeUnknownSync(OfficialRelease);
const hashFile = (file: string) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex");
const toolOutput = (command: string, args: string[], cwd?: string) =>
  NodeChildProcess.execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });

// 与 build-cli-archive.ts 的打包根目录一致：Linux 包不带版本号，Windows 包带。
export const archiveRoot = (version: string, platform: CliPlatform, arch: CliArch) =>
  platform === "linux" ? wslRuntimeArchiveStem(arch) : cliArchiveStem(version, platform, arch);

export function validateTemplateMembers(names: string[], verbose: string[], stem: string) {
  if (!names.length || names.length !== verbose.length) throw new Error("Archive listing mismatch");
  const seen = new Set<string>();
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!;
    const clean = name.replace(/\/$/, "");
    // 官方归档没有链接；全部拒绝链接/设备，且拒绝 tar 输出会转义的文件名。
    if (
      !/^[-d]/.test(verbose[i]!) ||
      !/^[A-Za-z0-9_$@+.,/()= -]+$/.test(name) ||
      name.includes(" ") ||
      clean.split("/").some((part) => !part || part === "." || part === "..") ||
      !(clean === stem || clean.startsWith(`${stem}/`)) ||
      seen.has(clean)
    ) {
      throw new Error(`Unsafe archive member: ${name}`);
    }
    seen.add(clean);
  }
  for (const member of [
    "node_modules",
    "resource-monitor",
    "client",
    stem.endsWith("win32-x64") ? "t3.exe" : "t3",
  ]) {
    if (!seen.has(`${stem}/${member}`)) throw new Error(`Missing archive member: ${member}`);
  }
}

export function assertX64Binary(
  file: string,
  platform: "linux" | "win",
  arch: "x64" | "arm64" | "ia32" = "x64",
) {
  const bytes = NodeFS.readFileSync(file);
  if (platform === "linux") {
    if (
      bytes.toString("hex", 0, 4) !== "7f454c46" ||
      bytes[4] !== 2 ||
      bytes[5] !== 1 ||
      bytes.readUInt16LE(18) !== 62
    ) {
      throw new Error(`Expected Linux x64 ELF: ${file}`);
    }
  } else {
    const offset = bytes.length >= 64 ? bytes.readUInt32LE(60) : bytes.length;
    if (
      bytes.toString("ascii", 0, 2) !== "MZ" ||
      offset + 6 > bytes.length ||
      bytes.readUInt32LE(offset) !== 0x4550 ||
      bytes.readUInt16LE(offset + 4) !== { x64: 0x8664, arm64: 0xaa64, ia32: 0x14c }[arch]
    ) {
      throw new Error(`Expected Windows x64 PE: ${file}`);
    }
  }
}

export function verifyOfficialTemplate(input: {
  repoRoot: string;
  hostPlatform: NodeJS.Platform;
  archive: string;
  metadata: string;
  sums: string;
  version: string;
  platform: CliPlatform;
  arch: CliArch;
}) {
  if (input.arch !== "x64" || input.platform === "mac")
    throw new Error("Template reuse only supports linux/win x64");
  const tag = `v${input.version}`;
  if (!/^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/.test(tag)) throw new Error("Expected nightly tag");
  const git = (...args: string[]) => toolOutput("git", args, input.repoRoot).trim();
  const gitRaw = (...args: string[]) => toolOutput("git", args, input.repoRoot);
  git("merge-base", "--is-ancestor", tag, "HEAD");
  if (git("diff", tag, "--", ...verbatimBaselinePaths))
    throw new Error("Official dependency baseline mismatch");
  const baseline = verifyDependencyBaseline({
    tagLockfile: gitRaw("show", `${tag}:pnpm-lock.yaml`),
    currentLockfile: NodeFS.readFileSync(NodePath.join(input.repoRoot, "pnpm-lock.yaml"), "utf8"),
    tagWorkspace: gitRaw("show", `${tag}:pnpm-workspace.yaml`),
    currentWorkspace: NodeFS.readFileSync(
      NodePath.join(input.repoRoot, "pnpm-workspace.yaml"),
      "utf8",
    ),
  });
  if (git("ls-files", "--others", "--exclude-standard", "--", "patches")) {
    throw new Error("Official dependency baseline mismatch: untracked patch");
  }
  verifyPatchBaseline({
    changes: git("diff", "--name-status", "--no-renames", tag, "--", "patches"),
    ...baseline,
  });
  const original = JSON.parse(git("show", `${tag}:apps/server/package.json`));
  const current = JSON.parse(
    NodeFS.readFileSync(NodePath.join(input.repoRoot, "apps/server/package.json"), "utf8"),
  );
  if (JSON.stringify({ ...current, version: original.version }) !== JSON.stringify(original))
    throw new Error("Server dependency baseline mismatch");
  const release = decodeOfficialRelease(JSON.parse(NodeFS.readFileSync(input.metadata, "utf8")));
  const releaseUrl = `https://github.com/pingdotgg/t3code/releases/tag/${tag}`;
  if (release.tag_name !== tag || release.html_url !== releaseUrl)
    throw new Error("Official release identity mismatch");
  const name = cliArchiveFileName(input.version, input.platform, input.arch);
  if (NodePath.basename(input.archive) !== name)
    throw new Error("Official archive basename mismatch");
  const verify = (assetName: string, file: string) => {
    const matches = release.assets.filter((asset) => asset.name === assetName);
    const asset = matches[0];
    const hash = hashFile(file);
    if (
      matches.length !== 1 ||
      !asset ||
      asset.browser_download_url !==
        `https://github.com/pingdotgg/t3code/releases/download/${tag}/${assetName}` ||
      asset.size !== NodeFS.statSync(file).size ||
      asset.digest !== `sha256:${hash}`
    )
      throw new Error(`Official asset hash/size/URL mismatch: ${assetName}`);
    return hash;
  };
  const archiveHash = verify(name, input.archive);
  const sumsHash = verify("SHA256SUMS", input.sums);
  const sums = NodeFS.readFileSync(input.sums, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.endsWith(`  ${name}`));
  if (sums.length !== 1 || sums[0] !== `${archiveHash}  ${name}`)
    throw new Error("SHA256SUMS mismatch");
  const tar = input.hostPlatform === "win32" ? windowsSystemTar() : "tar";
  const listing = (flag: string) => toolOutput(tar, [flag, input.archive]).trimEnd().split(/\r?\n/);
  validateTemplateMembers(
    listing("-tf"),
    listing("-tvf"),
    archiveRoot(input.version, input.platform, input.arch),
  );
  return {
    tag,
    upstreamCommit: git("rev-parse", `${tag}^{commit}`),
    releaseUrl,
    archiveHash,
    sumsHash,
    baselineTrees: git("ls-tree", tag, ...officialBaselinePaths, officialResourceMonitorPath).split(
      "\n",
    ),
  };
}

export const stageOfficialTemplate = Effect.fn("stageOfficialTemplate")(function* (input: {
  repoRoot: string;
  hostPlatform: NodeJS.Platform;
  archive: string;
  metadata: string;
  sums: string;
  version: string;
  platform: CliPlatform;
  arch: CliArch;
  stageRoot: string;
  contentDir: string;
}) {
  const provenance = yield* Effect.sync(() => verifyOfficialTemplate(input));
  const stem = archiveRoot(input.version, input.platform, input.arch);
  yield* Effect.sync(() =>
    NodeChildProcess.execFileSync(
      input.hostPlatform === "win32" ? windowsSystemTar() : "tar",
      [
        "-xf",
        input.archive,
        "-C",
        input.stageRoot,
        `${stem}/node_modules`,
        `${stem}/resource-monitor`,
        ...(input.platform === "linux" ? [`${stem}/lib`] : []),
      ],
      { stdio: "inherit" },
    ),
  );
  const reused: { path: string; bytes: number; sha256: string }[] = [];
  const walk = (relative: string) => {
    const absolute = NodePath.join(input.contentDir, relative);
    const stat = NodeFS.lstatSync(absolute);
    if (stat.isDirectory()) {
      for (const entry of NodeFS.readdirSync(absolute).sort()) walk(`${relative}/${entry}`);
    } else if (stat.isFile()) {
      if (
        /\.(node|dll|exe|so|so\.1)$/.test(relative) ||
        relative.endsWith("/t3-resource-monitor")
      ) {
        // node-pty 的源包保留其他 Windows 架构的 vendor 工具，ffi-rs 同时带 ia32 sibling。
        // 这些不供 x64 loader 使用，但也按目录声明校验其真实 PE 架构，完整记录原字节。
        const vendor = relative.includes("/third_party/conpty/");
        const arch =
          vendor && relative.includes("/win10-arm64/")
            ? "arm64"
            : relative.includes("/@yuuang/ffi-rs-win32-ia32-msvc/")
              ? "ia32"
              : "x64";
        assertX64Binary(absolute, vendor ? "win" : (input.platform as "linux" | "win"), arch);
      }
      reused.push({ path: relative, bytes: stat.size, sha256: hashFile(absolute) });
    } else throw new Error(`Unexpected extracted file type: ${relative}`);
  };
  yield* Effect.sync(() => {
    walk("node_modules");
    walk("resource-monitor");
    if (input.platform === "linux") walk("lib");
  });
  return { ...provenance, reused };
});

export function templateReceipt(input: {
  provenance: object;
  archivePath: string;
  builtExecutable: string;
  repoRoot: string;
}) {
  return {
    ...input.provenance,
    candidateSha256: hashFile(input.archivePath),
    forkExecutableSha256: hashFile(input.builtExecutable),
    forkHead: toolOutput("git", ["rev-parse", "HEAD"], input.repoRoot).trim(),
    forkDiffSha256: NodeCrypto.createHash("sha256")
      .update(toolOutput("git", ["diff", "HEAD", "--binary"], input.repoRoot))
      .digest("hex"),
  };
}
