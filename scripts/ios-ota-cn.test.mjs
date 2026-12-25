import { afterEach, describe, expect, it } from "vite-plus/test";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  buildEnvironment,
  createManifest,
  publish,
  register,
  rollback,
  status,
} from "./ios-ota-cn.mjs";

const URL_ENV = "https://updates.example/ota/manifest";
const env = {
  T3CODE_MOBILE_UPDATES_URL: URL_ENV,
  MOBILE_VERSION_POLICY: "fingerprint",
};
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

/** 用假的导出步骤驱动发布流程；`version` 决定导出的包内容。 */
function fixture() {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ios-ota-"));
  roots.push(base);
  const state = NodePath.join(base, "state");
  const root = NodePath.join(base, "apk");
  const fake = { version: "base", fingerprint: "fp1" };
  const deps = {
    cleanHead: () => `commit-${fake.version}`,
    readIpa: () => ({
      fingerprint: "fp1",
      plist: { EXUpdatesEnabled: true, EXUpdatesURL: URL_ENV },
    }),
    stage: ({ dir }) => {
      NodeFS.mkdirSync(dir, { recursive: true });
      return fake.fingerprint;
    },
    exportApp: ({ dir }) => {
      const bundle = NodePath.join(dir, "entry.hbc");
      const image = NodePath.join(dir, "image");
      NodeFS.writeFileSync(bundle, `bundle-${fake.version}`);
      NodeFS.writeFileSync(image, "same image");
      return { bundle, assets: [{ file: image, ext: "png" }], expoClient: { name: "T3" } };
    },
  };
  const runtime = NodePath.join(root, "ota/ios/fp1");
  const live = () => JSON.parse(NodeFS.readFileSync(NodePath.join(runtime, "manifest.json")));
  const liveBundle = () =>
    NodeFS.readFileSync(
      NodePath.join(runtime, "assets", NodePath.basename(live().launchAsset.url)),
      "utf8",
    );
  const release = (version) => {
    fake.version = version;
    return publish({ state }, deps);
  };
  register({ state, root, ipa: "app.ipa", env }, deps);
  return { state, root, runtime, fake, deps, live, liveBundle, release };
}

describe("ios ota", () => {
  it("stores the IPA baseline without going live, then publishes a manifest", () => {
    const ota = fixture();
    expect(NodeFS.existsSync(NodePath.join(ota.runtime, "manifest.json"))).toBe(false);

    ota.release("v1");

    expect(ota.live()).toMatchObject({
      runtimeVersion: "fp1",
      metadata: { commit: "commit-v1" },
      extra: { expoClient: { name: "T3" } },
    });
    expect(ota.live().launchAsset.url).toMatch(/^ios\/fp1\/assets\/[0-9a-f]{32}\.bundle$/);
    expect(ota.live().launchAsset.hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ota.liveBundle()).toBe("bundle-v1");
  });

  it("rolls back to the previous content with a newer manifest and drops unused files", () => {
    const ota = fixture();
    ota.release("v1");
    ota.release("v2");
    const before = ota.live();

    rollback({ state: ota.state });

    expect(ota.liveBundle()).toBe("bundle-v1");
    expect(ota.live().id).not.toBe(before.id);
    expect(Date.parse(ota.live().createdAt)).toBeGreaterThan(Date.parse(before.createdAt));
    // 底版、v1 和共用的图片。
    expect(NodeFS.readdirSync(NodePath.join(ota.runtime, "assets"))).toHaveLength(3);
  });

  it("keeps only the newest releases", () => {
    const ota = fixture();
    for (const version of ["v1", "v2", "v3", "v4"]) ota.release(version);

    rollback({ state: ota.state });
    rollback({ state: ota.state });

    expect(ota.liveBundle()).toBe("bundle-v2");
    expect(() => rollback({ state: ota.state })).toThrow("没有更早的版本");
  });

  it("writes nothing when the native fingerprint differs or on a dry run", () => {
    const ota = fixture();
    ota.release("v1");
    const snapshot = () => NodeFS.readdirSync(ota.root, { recursive: true }).toSorted();
    const files = snapshot();
    const manifest = ota.live();

    publish({ state: ota.state, dryRun: true }, ota.deps);
    rollback({ state: ota.state, dryRun: true });
    ota.fake.fingerprint = "fp2";

    expect(() => ota.release("v2")).toThrow("要出新 IPA");
    expect(snapshot()).toEqual(files);
    expect(ota.live()).toEqual(manifest);
    expect(NodeFS.readdirSync(ota.state).filter((name) => name.startsWith("work-"))).toEqual([]);
  });

  it("refuses a rollback while a publish is between storing files and switching", () => {
    const ota = fixture();
    ota.release("v1");
    const exportApp = ota.deps.exportApp;
    let refused;
    ota.deps.exportApp = (options) => ({
      ...exportApp(options),
      // 资源写完之后、读历史之前才会取 expoClient。
      get expoClient() {
        try {
          rollback({ state: ota.state });
        } catch (error) {
          refused = error.message;
        }
        return { name: "T3" };
      },
    });

    ota.release("v2");

    expect(refused).toMatch("正在进行");
    expect(ota.liveBundle()).toBe("bundle-v2");
  });

  it("names a leftover lock and how to clear it", () => {
    const ota = fixture();
    const lock = NodePath.join(ota.runtime, "lock");
    const { pid } = NodeChildProcess.spawnSync(process.execPath, ["-e", ""]);
    NodeFS.writeFileSync(lock, JSON.stringify({ pid, command: "publish", startedAt: "x" }));

    expect(() => ota.release("v1")).toThrow(`删掉 ${lock}`);
    NodeFS.rmSync(lock);
    ota.release("v1");
    expect(ota.liveBundle()).toBe("bundle-v1");
  });

  it("keeps the live release when a file it would switch to is damaged", () => {
    const ota = fixture();
    ota.release("v1");
    const v1 = NodePath.join(ota.runtime, "assets", NodePath.basename(ota.live().launchAsset.url));
    ota.release("v2");
    NodeFS.writeFileSync(v1, "");
    const before = ota.live();

    expect(() => rollback({ state: ota.state })).toThrow("缺失或损坏");
    expect(ota.live()).toEqual(before);
  });

  /** 让目标文件的临时名变成目录，写到这一步就失败，等同于在这里被中断。 */
  const interruptAt = (ota, file, action) => {
    const blocker = NodePath.join(ota.runtime, `${file}.tmp`);
    NodeFS.mkdirSync(blocker);
    expect(action).toThrow();
    NodeFS.rmSync(blocker, { recursive: true });
  };

  it("rolls back from what is live after an interrupted publish", () => {
    const ota = fixture();
    ota.release("v1");
    interruptAt(ota, "manifest.json", () => ota.release("v2"));

    expect(status({ state: ota.state }).releases).toEqual(["commit-base", "commit-v1"]);
    rollback({ state: ota.state });
    expect(ota.liveBundle()).toBe("bundle-base");
  });

  it("forgets a first publish that never went live", () => {
    const ota = fixture();
    interruptAt(ota, "manifest.json", () => ota.release("v1"));

    expect(status({ state: ota.state })).toMatchObject({ releases: ["commit-base"], live: null });
  });

  it("rolls back from what is live after an interrupted rollback", () => {
    const ota = fixture();
    ota.release("v1");
    ota.release("v2");
    interruptAt(ota, "history.json", () => rollback({ state: ota.state }));
    expect(ota.liveBundle()).toBe("bundle-v1");

    rollback({ state: ota.state });

    expect(ota.liveBundle()).toBe("bundle-base");
  });

  it("does nothing when the commit is already the newest release", () => {
    const ota = fixture();
    ota.release("v1");
    ota.release("v2");
    const before = ota.live();

    expect(ota.release("v2")).toMatchObject({ unchanged: true });
    expect(ota.live()).toEqual(before);
    rollback({ state: ota.state });
    expect(ota.liveBundle()).toBe("bundle-v1");
  });

  it("refuses an IPA built for another update server", () => {
    const ota = fixture();
    expect(() =>
      register(
        {
          state: ota.state,
          root: ota.root,
          ipa: "app.ipa",
          env: { ...env, T3CODE_MOBILE_UPDATES_URL: "https://other.example/ota/manifest" },
        },
        ota.deps,
      ),
    ).toThrow("地址与当前环境不一致");
    expect(() =>
      register(
        {
          state: ota.state,
          root: ota.root,
          ipa: "app.ipa",
          env: { ...env, T3CODE_MOBILE_UPDATES_URL: "https://u.expo.dev/x" },
        },
        ota.deps,
      ),
    ).toThrow("自建更新服务");
  });

  it("keeps the manifest time moving forward and stores no secrets", () => {
    const release = { launchAsset: {}, assets: [], expoClient: {} };
    expect(createManifest(release, "fp", "2030-01-01T00:00:00.000Z", 0).createdAt).toBe(
      "2030-01-01T00:00:01.000Z",
    );
    expect(
      buildEnvironment({
        PATH: "/bin",
        APP_VARIANT: "production",
        T3CODE_IOS_PERSONAL_TEAM: "1",
        EXPO_TOKEN: "x",
        EXPO_UPDATES_FINGERPRINT_OVERRIDE: "x",
        HOME: "/home",
        AWS_SECRET: "x",
      }),
    ).toEqual({ PATH: "/bin", APP_VARIANT: "production", T3CODE_IOS_PERSONAL_TEAM: "1" });
  });
});
