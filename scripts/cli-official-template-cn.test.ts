// oxlint-disable effecttsgo/node-builtin-import -- 二进制夹具通过 Node 的文件系统和子进程构造真实 Git 仓库。
import { describe, expect, it } from "vite-plus/test";
import {
  archiveRoot,
  validateTemplateMembers,
  verifyOfficialTemplate,
  verifyDependencyBaseline,
  verifyPatchBaseline,
  assertX64Binary,
} from "./cli-official-template-cn.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const stem = archiveRoot("0.0.46-nightly.20261008.2833", "linux", "x64");
const members = [
  stem,
  ...["node_modules", "resource-monitor", "client", "t3"].map((name) => `${stem}/${name}`),
];
describe("official template safety", () => {
  it("matches the root folder each official archive uses", () => {
    expect(archiveRoot("1.2.3", "linux", "x64")).toBe("t3-linux-x64");
    expect(archiveRoot("1.2.3", "win", "x64")).toBe("t3-1.2.3-win32-x64");
  });
  it.each([
    `${stem}/../escape`,
    "/absolute",
    `${stem}/node_modules/../../escape`,
    `${stem}/a\\b`,
    "another-root/a",
  ])("rejects unsafe path %s", (bad) => {
    expect(() =>
      validateTemplateMembers([...members, bad], [...members.map(() => "d"), "-"], stem),
    ).toThrow();
  });
  it.each(["l", "h", "b", "c", "p"])("rejects link or special type %s", (type) => {
    expect(() => validateTemplateMembers(members, [type, "d", "d", "d", "-"], stem)).toThrow();
  });
  it("accepts regular files and directories only", () => {
    expect(() => validateTemplateMembers(members, ["d", "d", "d", "d", "-"], stem)).not.toThrow();
  });
  it("rejects a wrong architecture before packaging", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zh-arch-test-"));
    try {
      const file = NodePath.join(dir, "binary");
      NodeFS.writeFileSync(file, Buffer.alloc(128));
      expect(() => assertX64Binary(file, "linux")).toThrow("Expected Linux x64");
      expect(() => assertX64Binary(file, "win")).toThrow("Expected Windows x64");
    } finally {
      NodeFS.rmSync(dir, { recursive: true });
    }
  });
  it("rejects unsupported template target before looking up sources", () => {
    expect(() =>
      verifyOfficialTemplate({
        repoRoot: "missing",
        hostPlatform: "darwin",
        archive: "missing",
        metadata: "missing",
        sums: "missing",
        version: "bad",
        platform: "mac",
        arch: "arm64",
      }),
    ).toThrow("only supports");
  });
});

const NIGHTLY_VERSION = "0.1.14-nightly.20261128.5413";
const NIGHTLY_TAG = `v${NIGHTLY_VERSION}`;

const sha256File = (file: string) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex");

function buildBaseLockfile(options?: {
  serverRuntimeDepVersion?: string;
  sharedOptionalDepVersion?: string;
  extraServerPackages?: string[];
  webDeps?: Array<{ name: string; version: string }>;
  serverDevVersion?: string;
}) {
  const runtimeVer = options?.serverRuntimeDepVersion ?? "1.0.0";
  const optVer = options?.sharedOptionalDepVersion ?? "2.0.0";
  const serverDevVer = options?.serverDevVersion ?? "5.0.0";
  const extraDeps = (options?.extraServerPackages ?? [])
    .map((pkg) => `      ${pkg}:\n        specifier: 1.0.0\n        version: 1.0.0`)
    .join("\n");
  const webDepsYaml = (options?.webDeps ?? [{ name: "react", version: "19.3.0" }])
    .map(
      (dep) =>
        `      '${dep.name}':\n        specifier: ${dep.version}\n        version: ${dep.version}`,
    )
    .join("\n");
  const extraPkgsYaml = (options?.extraServerPackages ?? [])
    .map((pkg) => `  ${pkg}@1.0.0:\n    resolution: {integrity: sha512-${pkg}}`)
    .join("\n");
  const extraSnapsYaml = (options?.extraServerPackages ?? [])
    .map((pkg) => `  ${pkg}@1.0.0: {}`)
    .join("\n");
  const webPkgsYaml = (options?.webDeps ?? [{ name: "react", version: "19.3.0" }])
    .map(
      (dep) => `  '${dep.name}@${dep.version}':\n    resolution: {integrity: sha512-${dep.name}}`,
    )
    .join("\n");
  const webSnapsYaml = (options?.webDeps ?? [{ name: "react", version: "19.3.0" }])
    .map((dep) => `  '${dep.name}@${dep.version}': {}`)
    .join("\n");

  return `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.14.0
        version: 12.14.0

packages:

  pnpm@12.14.0:
    resolution: {integrity: sha512-pnpm}

snapshots:

  pnpm@12.14.0: {}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  apps/server:
    dependencies:
      '@t3tools/shared':
        specifier: workspace:*
        version: link:../../packages/shared
      undici:
        specifier: 'catalog:'
        version: 8.12.4
${extraDeps ? `${extraDeps}\n` : ""}    devDependencies:
      vitest:
        specifier: ${serverDevVer}
        version: ${serverDevVer}

  packages/shared:
    dependencies:
      effect:
        specifier: 'catalog:'
        version: 4.1.6(patch_hash=abc)
      runtime-dep:
        specifier: ${runtimeVer}
        version: ${runtimeVer}
    optionalDependencies:
      opt-dep:
        specifier: ${optVer}
        version: ${optVer}

  apps/mobile:
    dependencies:
      react-native-webview:
        specifier: 14.0.1
        version: 14.0.1(patch_hash=mobile)

  apps/web:
    dependencies:
${webDepsYaml}

packages:

  react-native-webview@14.0.1:
    resolution: {integrity: sha512-mobile}

  effect@4.1.6:
    resolution: {integrity: sha512-effect}

  opt-dep@${optVer}:
    resolution: {integrity: sha512-opt}

  runtime-dep@${runtimeVer}:
    resolution: {integrity: sha512-runtime}

  transitive-dep@3.0.0:
    resolution: {integrity: sha512-transitive}

  undici@8.12.4:
    resolution: {integrity: sha512-undici}

  vitest@${serverDevVer}:
    resolution: {integrity: sha512-vitest}

${webPkgsYaml}
${extraPkgsYaml ? `${extraPkgsYaml}\n` : ""}
snapshots:

  react-native-webview@14.0.1(patch_hash=mobile): {}
  effect@4.1.6(patch_hash=abc): {}

  opt-dep@${optVer}: {}

  runtime-dep@${runtimeVer}:
    dependencies:
      transitive-dep: 3.0.0

  transitive-dep@3.0.0: {}

  undici@8.12.4: {}

  vitest@${serverDevVer}: {}

${webSnapsYaml}
${extraSnapsYaml ? `${extraSnapsYaml}\n` : ""}`;
}

function buildWorkspaceYaml(options?: {
  overrideUndici?: string;
  catalogUndici?: string;
  extraCatalog?: Record<string, string>;
  permissions?: Record<string, { skills: boolean }>;
  minimumReleaseAgeExclude?: string[];
  patchedDependencies?: Record<string, string>;
  packageExtensions?: Record<string, Record<string, Record<string, string>>>;
}) {
  const catalogEntries: Record<string, string> = {
    effect: "4.1.6",
    undici: options?.catalogUndici ?? "8.12.4",
    react: "19.3.0",
    ...options?.extraCatalog,
  };
  const overrides: Record<string, string> = {
    undici: options?.overrideUndici ?? "catalog:",
  };
  const permissions = options?.permissions ?? {
    "drizzle-kit": { skills: false },
  };
  const minAge = options?.minimumReleaseAgeExclude ?? ["effect@4.1.6"];
  const patched = options?.patchedDependencies ?? {
    "effect@4.1.6": "patches/effect@4.1.6.patch",
    "react-native-webview@14.0.1": "patches/react-native-webview@14.0.1.patch",
  };
  const extensions = options?.packageExtensions ?? {
    "@effect/vitest@*": { dependencies: { "vite-plus": "catalog:" } },
  };
  const formatMap = (obj: Record<string, string>, indent = "  ") =>
    Object.entries(obj)
      .map(([k, v]) => `${indent}"${k}": "${v}"`)
      .join("\n");

  return [
    "packages:",
    "  - apps/*",
    "  - packages/*",
    "",
    "catalog:",
    formatMap(catalogEntries),
    "",
    "overrides:",
    formatMap(overrides),
    "",
    "packageExtensions:",
    ...Object.entries(extensions).flatMap(([k, v]) => [
      `  "${k}":`,
      "    dependencies:",
      formatMap(v.dependencies ?? {}, "      "),
    ]),
    "",
    "patchedDependencies:",
    formatMap(patched),
    "",
    "permissions:",
    ...Object.entries(permissions).flatMap(([k, v]) => [`  "${k}":`, `    skills: ${v.skills}`]),
    "",
    "minimumReleaseAgeExclude:",
    ...minAge.map((entry) => `  - "${entry}"`),
    "",
  ].join("\n");
}

function createTemplateBaselineFixture(setupCurrent?: (repoRoot: string) => void) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cn-template-baseline-"));
  const repoRoot = NodePath.join(root, "repo");
  const assetsDir = NodePath.join(root, "assets");
  NodeFS.mkdirSync(repoRoot, { recursive: true });
  NodeFS.mkdirSync(assetsDir, { recursive: true });

  const writeRepoFile = (rel: string, content: string) => {
    const abs = NodePath.join(repoRoot, rel);
    NodeFS.mkdirSync(NodePath.dirname(abs), { recursive: true });
    NodeFS.writeFileSync(abs, content);
  };

  writeRepoFile(
    "apps/server/package.json",
    JSON.stringify(
      { name: "t3", version: "0.1.13", dependencies: { undici: "catalog:" } },
      null,
      2,
    ),
  );
  writeRepoFile("patches/effect@4.1.6.patch", "diff --git a/a b/a\n");
  writeRepoFile("patches/react-native-webview@14.0.1.patch", "diff --git a/m b/m\n");
  writeRepoFile("patches/orphan@1.0.0.patch", "diff --git a/o b/o\n");
  writeRepoFile("scripts/lib/cli-external-packages.ts", "export const x = 1;\n");
  writeRepoFile("native/resource-monitor/Cargo.toml", "[package]\nname = 'rm'\n");
  writeRepoFile("pnpm-workspace.yaml", buildWorkspaceYaml());
  writeRepoFile("pnpm-lock.yaml", buildBaseLockfile());

  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: repoRoot, stdio: "pipe" });
  git("init");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-m",
    "baseline",
  );
  git("tag", NIGHTLY_TAG);

  if (setupCurrent) {
    setupCurrent(repoRoot);
  }

  const stem = "t3-linux-x64";
  const stageDir = NodePath.join(root, "stage");
  const stemDir = NodePath.join(stageDir, stem);
  for (const sub of ["node_modules", "resource-monitor", "client"]) {
    NodeFS.mkdirSync(NodePath.join(stemDir, sub), { recursive: true });
  }
  NodeFS.writeFileSync(NodePath.join(stemDir, "t3"), "bin");

  const archiveName = `t3-${NIGHTLY_VERSION}-linux-x64.tar.gz`;
  const archive = NodePath.join(assetsDir, archiveName);
  NodeChildProcess.execFileSync("tar", ["-czf", archive, "-C", stageDir, stem], { stdio: "pipe" });

  const archiveHash = sha256File(archive);
  const sums = NodePath.join(assetsDir, "SHA256SUMS");
  NodeFS.writeFileSync(sums, `${archiveHash}  ${archiveName}\n`);
  const sumsHash = sha256File(sums);

  const metadata = NodePath.join(assetsDir, "upstream-release.json");
  NodeFS.writeFileSync(
    metadata,
    JSON.stringify({
      tag_name: NIGHTLY_TAG,
      html_url: `https://github.com/pingdotgg/t3code/releases/tag/${NIGHTLY_TAG}`,
      assets: [
        {
          name: archiveName,
          size: NodeFS.statSync(archive).size,
          digest: `sha256:${archiveHash}`,
          browser_download_url: `https://github.com/pingdotgg/t3code/releases/download/${NIGHTLY_TAG}/${archiveName}`,
        },
        {
          name: "SHA256SUMS",
          size: NodeFS.statSync(sums).size,
          digest: `sha256:${sumsHash}`,
          browser_download_url: `https://github.com/pingdotgg/t3code/releases/download/${NIGHTLY_TAG}/SHA256SUMS`,
        },
      ],
    }),
  );

  return {
    cleanup: () => NodeFS.rmSync(root, { recursive: true, force: true }),
    runVerify: () =>
      verifyOfficialTemplate({
        repoRoot,
        hostPlatform: "darwin",
        archive,
        metadata,
        sums,
        version: NIGHTLY_VERSION,
        platform: "linux",
        arch: "x64",
      }),
  };
}

describe("official dependency baseline verification", () => {
  it("allows adding apps/web dependencies, devDependencies, permissions, minimumReleaseAgeExclude, and unused catalog entries", () => {
    const fixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "pnpm-lock.yaml"),
        buildBaseLockfile({
          webDeps: [
            { name: "react", version: "19.3.0" },
            { name: "@ui-sdk/core", version: "0.1.0-beta.17" },
            { name: "@ui-sdk/react", version: "0.1.0-beta.17" },
          ],
          serverDevVersion: "5.1.0",
        }),
      );
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "pnpm-workspace.yaml"),
        buildWorkspaceYaml({
          extraCatalog: { "@ui-sdk/react": "0.1.0-beta.17" },
          permissions: {
            "@ui-sdk/core": { skills: false },
            "drizzle-kit": { skills: false },
          },
          minimumReleaseAgeExclude: [
            "effect@4.1.6",
            "@ui-sdk/core@0.1.0-beta.17",
            "@ui-sdk/react@0.1.0-beta.17",
          ],
        }),
      );
    });
    try {
      const provenance = fixture.runVerify();
      expect(provenance.tag).toBe(NIGHTLY_TAG);
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects a version change in the server production closure and lists diff items", () => {
    const fixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "pnpm-lock.yaml"),
        buildBaseLockfile({ serverRuntimeDepVersion: "1.0.1" }),
      );
    });
    try {
      expect(() => fixture.runVerify()).toThrow(/Official dependency baseline mismatch/);
      expect(() => fixture.runVerify()).toThrow(/\+ runtime-dep@1\.0\.1/);
      expect(() => fixture.runVerify()).toThrow(/- runtime-dep@1\.0\.0/);
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects overrides changes in pnpm-workspace.yaml", () => {
    const fixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "pnpm-workspace.yaml"),
        buildWorkspaceYaml({ overrideUndici: "8.12.5" }),
      );
    });
    try {
      expect(() => fixture.runVerify()).toThrow(/Official dependency baseline mismatch.*overrides/);
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects changes to catalog entries referenced by the server closure", () => {
    const fixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "pnpm-workspace.yaml"),
        buildWorkspaceYaml({ catalogUndici: "8.12.5" }),
      );
    });
    try {
      expect(() => fixture.runVerify()).toThrow(/Official dependency baseline mismatch.*catalog/);
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects unknown and shared patch owners and follows fallback transitive packages", () => {
    const lock = buildBaseLockfile().replace("  transitive-dep@3.0.0: {}", "");
    const workspace = buildWorkspaceYaml();
    const baseline = verifyDependencyBaseline({
      tagLockfile: lock,
      currentLockfile: lock,
      tagWorkspace: workspace,
      currentWorkspace: workspace,
    });
    expect(baseline.serverPackageNames.has("transitive-dep")).toBe(true);
    const file = "patches/mobile.patch";
    for (const patchedDependencies of [
      { "not-in-lock@1": file },
      { "effect@4.1.6": file, "react-native-webview@14.0.1": file },
      { "transitive-dep@3.0.0": file },
    ]) {
      expect(() =>
        verifyPatchBaseline({ ...baseline, patchedDependencies, changes: "M\t" + file }),
      ).toThrow(/patch differs/);
    }
  });

  it("accepts a modified mobile patch outside both server closures", () => {
    const fixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "patches/react-native-webview@14.0.1.patch"),
        "diff --git a/m b/m\n+camera\n",
      );
    });
    try {
      expect(() => fixture.runVerify()).not.toThrow();
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects patchedDependencies and verbatim file changes", () => {
    const patchedFixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "pnpm-workspace.yaml"),
        buildWorkspaceYaml({
          patchedDependencies: { "effect@4.1.6": "patches/effect@4.1.7.patch" },
        }),
      );
    });
    try {
      expect(() => patchedFixture.runVerify()).toThrow(
        /Official dependency baseline mismatch.*patchedDependencies/,
      );
    } finally {
      patchedFixture.cleanup();
    }

    const patchFileFixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "patches/effect@4.1.6.patch"),
        "diff --git a/a b/a\n+edited\n",
      );
    });
    try {
      expect(() => patchFileFixture.runVerify()).toThrow(/Official dependency baseline mismatch/);
    } finally {
      patchFileFixture.cleanup();
    }

    for (const [name, change] of [
      [
        "untracked",
        (repoRoot: string) =>
          NodeFS.writeFileSync(NodePath.join(repoRoot, "patches/untracked.patch"), "x\n"),
      ],
      [
        "added",
        (repoRoot: string) =>
          NodeFS.writeFileSync(NodePath.join(repoRoot, "patches/new@1.0.0.patch"), "x\n"),
      ],
      [
        "deleted",
        (repoRoot: string) =>
          NodeFS.rmSync(NodePath.join(repoRoot, "patches/react-native-webview@14.0.1.patch")),
      ],
      [
        "unregistered",
        (repoRoot: string) =>
          NodeFS.writeFileSync(NodePath.join(repoRoot, "patches/orphan@1.0.0.patch"), "x\n"),
      ],
    ] as const) {
      const fixture = createTemplateBaselineFixture((repoRoot) => {
        change(repoRoot);
        if (name !== "untracked")
          NodeChildProcess.execFileSync("git", ["add", "-A"], { cwd: repoRoot });
      });
      try {
        expect(() => fixture.runVerify(), name).toThrow(/Official dependency baseline mismatch/);
      } finally {
        fixture.cleanup();
      }
    }

    const externalsFixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "scripts/lib/cli-external-packages.ts"),
        "export const x = 2;\n",
      );
    });
    try {
      expect(() => externalsFixture.runVerify()).toThrow(/Official dependency baseline mismatch/);
    } finally {
      externalsFixture.cleanup();
    }
  });

  it("caps reported closure diff entries at 20 items", () => {
    const extras = Array.from({ length: 25 }, (_, i) => `extra-pkg-${String(i).padStart(2, "0")}`);
    const fixture = createTemplateBaselineFixture((repoRoot) => {
      NodeFS.writeFileSync(
        NodePath.join(repoRoot, "pnpm-lock.yaml"),
        buildBaseLockfile({ extraServerPackages: extras }),
      );
    });
    try {
      let message = "";
      try {
        fixture.runVerify();
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("Official dependency baseline mismatch");
      const diffEntries = message.match(/[+-] extra-pkg-\d+@1\.0\.0/g) ?? [];
      expect(diffEntries.length).toBe(20);
      expect(message).toMatch(/5 more/);
    } finally {
      fixture.cleanup();
    }
  });
});
