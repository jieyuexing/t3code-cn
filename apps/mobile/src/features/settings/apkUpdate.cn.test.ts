import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  apkDownloadPercent,
  apkDownloadUrl,
  apkJobTag,
  apkPackageName,
  type ApkTarget,
  computerManifestUrls,
  fetchApkManifest,
  isApkNewer,
  matchesApkIntegrity,
  openApkInstaller,
  parseApkJobTag,
  parseApkManifest,
  parseReadyApk,
  planApkUpdate,
  RELEASE_MANIFEST_URL,
  verifiedApk,
} from "./apkUpdate.cn";

const direct = (httpBaseUrl: string) => ({
  httpBaseUrl,
  target: { _tag: "PrimaryConnectionTarget" },
});

const SHA256 = "a".repeat(64);
const COMPUTER_URL = "https://host.example.ts.net/apk/latest.json";
const release = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    file: "yuezhan-26122601.apk",
    versionCode: 26122601,
    size: 3,
    sha256: SHA256,
    ...fields,
  });

describe("App 内更新 APK", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("电脑地址取主机根、去重、跳过 relay 与坏地址", () => {
    expect(
      computerManifestUrls([
        direct("https://host.example.ts.net/"),
        direct("https://host.example.ts.net/some/base"),
        direct("http://192.168.1.20:3773"),
        {
          httpBaseUrl: "https://relay.example.com/env/1",
          target: { _tag: "RelayConnectionTarget" },
        },
        direct("not a url"),
        direct("file:///data/x"),
      ]),
    ).toEqual([COMPUTER_URL, "http://192.168.1.20:3773/apk/latest.json"]);
    expect(computerManifestUrls([])).toEqual([]);
  });

  it("电脑清单兼容旧格式，带了大小和摘要就必须都合法", () => {
    expect(
      parseApkManifest('{"file":"t3code-fork-0.1.0-26120612-abc1234.apk","versionCode":26120612}'),
    ).toEqual({
      file: "t3code-fork-0.1.0-26120612-abc1234.apk",
      versionCode: 26120612,
      integrity: null,
    });
    expect(parseApkManifest(release())?.integrity).toEqual({ size: 3, sha256: SHA256 });
    for (const bad of [
      "<!doctype html><html></html>",
      "null",
      '{"file":"../x.apk","versionCode":1}',
      '{"file":"https://evil.example/x.apk","versionCode":1}',
      '{"file":"x.zip","versionCode":1}',
      '{"file":"x.apk","versionCode":"26120612"}',
      '{"file":"x.apk","versionCode":0}',
      release({ size: undefined }),
      release({ sha256: undefined }),
      release({ size: 0 }),
      release({ size: "3" }),
      release({ sha256: SHA256.toUpperCase() }),
      release({ sha256: "abc" }),
    ]) {
      expect(parseApkManifest(bad), bad).toBeNull();
    }
  });

  it("GitHub 清单要求大小、摘要和约定的文件名", () => {
    expect(parseApkManifest(release(), true)?.file).toBe("yuezhan-26122601.apk");
    for (const bad of [
      release({ size: undefined, sha256: undefined }),
      release({ file: "yuezhan-26122602.apk" }),
      release({ file: "../yuezhan-26122601.apk" }),
      release({ file: "other-26122601.apk" }),
    ]) {
      expect(parseApkManifest(bad, true), bad).toBeNull();
    }
  });

  it("下载地址与清单同目录，文件名转义", () => {
    expect(apkDownloadUrl(RELEASE_MANIFEST_URL, "yuezhan-26122601.apk")).toBe(
      "https://github.com/jieyuexing/t3code-cn-build/releases/download/android-latest/yuezhan-26122601.apk",
    );
    expect(apkDownloadUrl("https://h.example/apk/latest.json", "a b.apk")).toBe(
      "https://h.example/apk/a%20b.apk",
    );
  });

  it("按 versionCode 数值比较，本机读不出时当作可更新", () => {
    expect(isApkNewer(26120612, "26120518")).toBe(true);
    expect(isApkNewer(26120612, "26120612")).toBe(false);
    expect(isApkNewer(26120612, "26120700")).toBe(false);
    expect(isApkNewer(26120612, null)).toBe(true);
    expect(isApkNewer(26120612, "dev")).toBe(true);
  });

  it("进度百分比在缺总长时为空", () => {
    expect(apkDownloadPercent(51, 102)).toBe(50);
    expect(apkDownloadPercent(200, 102)).toBe(100);
    expect(apkDownloadPercent(10, -1)).toBeNull();
  });

  it("取清单不带凭据，非 2xx 当作不可用", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response(release()));
    const signal = new AbortController().signal;
    await expect(fetchApkManifest(RELEASE_MANIFEST_URL, signal, request)).resolves.toMatchObject({
      versionCode: 26122601,
    });
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      credentials: "omit",
      headers: { "Cache-Control": "no-cache" },
    });
    expect(Object.keys(request.mock.calls[0]?.[1]?.headers ?? {})).toEqual(["Cache-Control"]);
    request.mockResolvedValueOnce(new Response(release(), { status: 404 }));
    await expect(fetchApkManifest(RELEASE_MANIFEST_URL, signal, request)).resolves.toBeNull();
  });

  it("取清单超时后放弃，才能换下一个来源", async () => {
    vi.useFakeTimers();
    const request = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const result = fetchApkManifest(RELEASE_MANIFEST_URL, new AbortController().signal, request);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toBeNull();
  });

  it("后台时按原生计时放弃挂住的清单请求", async () => {
    const hanging: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) =>
        init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    await expect(
      fetchApkManifest(RELEASE_MANIFEST_URL, new AbortController().signal, hanging, async () => {}),
    ).resolves.toBeNull();
  });

  it("大小或摘要不符即不通过，旧清单不算摘要", async () => {
    const digest = vi.fn(async () => SHA256);
    const integrity = { size: 3, sha256: SHA256 };
    await expect(matchesApkIntegrity({ size: 3, digest }, integrity)).resolves.toBe(true);
    await expect(matchesApkIntegrity({ size: 2, digest }, integrity)).resolves.toBe(false);
    await expect(
      matchesApkIntegrity({ size: 3, digest }, { size: 3, sha256: "b".repeat(64) }),
    ).resolves.toBe(false);
    digest.mockClear();
    await expect(matchesApkIntegrity({ size: 1, digest }, null)).resolves.toBe(true);
    expect(digest).not.toHaveBeenCalled();
  });

  it("摘要算不出算作不通过", async () => {
    const digest = async (): Promise<string> => {
      throw new Error("unreadable");
    };
    await expect(
      matchesApkIntegrity({ size: 3, digest }, { size: 3, sha256: SHA256 }),
    ).resolves.toBe(false);
  });
});

const found = (versionCode: number, fields: Partial<ApkTarget> = {}): ApkTarget => ({
  versionCode,
  integrity: { size: 3, sha256: SHA256 },
  source: "github",
  url: `https://x.example/yuezhan-${versionCode}.apk`,
  ...fields,
});
const github = found(102);
const computer = found(102, { source: "computer" });
const other = { size: 3, sha256: "b".repeat(64) };

describe("用户点了检查、读到清单后，手上的包怎么办", () => {
  it.each([
    ["手上没有，有新版", found(101), null, "aim"],
    ["没有新版", found(100), null, "drop"],
    ["不降级", found(99), null, "drop"],
    ["三项都相同", found(102), github, "keep"],
    ["摘要变了", found(102, { integrity: other }), github, "aim"],
    ["大小变了", found(102, { integrity: { size: 4, sha256: SHA256 } }), github, "aim"],
    ["有更新的版本", found(103), github, "aim"],
    ["GitHub 退回较低的新版", found(101), github, "aim"],
    ["GitHub 撤回", found(100), github, "drop"],
    ["电脑的包比 GitHub 新", found(101), computer, "keep"],
    ["电脑的包和 GitHub 一样", found(102), computer, "keep"],
    ["电脑的包和 GitHub 同版不同摘要", found(102, { integrity: other }), computer, "aim"],
    ["电脑的包没有摘要，GitHub 有", found(102), { ...computer, integrity: null }, "aim"],
    ["GitHub 的包，电脑的旧清单没写摘要", { ...computer, integrity: null }, github, "keep"],
    ["GitHub 的包，电脑同版不同摘要", { ...computer, integrity: other }, github, "keep"],
    ["GitHub 的包，电脑上更旧", found(101, { source: "computer" }), github, "keep"],
    ["GitHub 的包，电脑上更新", found(103, { source: "computer" }), github, "aim"],
  ] as const)("%s", (_name, manifest, current, plan) => {
    expect(planApkUpdate({ found: manifest, installedBuild: "100", current })).toBe(plan);
  });
});

describe("留在手机上的身份和记录", () => {
  const LEGACY =
    `{"versionCode":102,"integrity":{"size":3,"sha256":"${SHA256}"},"source":"github",` +
    `"url":"https://x.example/yuezhan-102.apk","manual":true}`;

  it("系统任务的身份和 26122907 写的逐字相同，才接得上它的下载；自动下的不认", () => {
    expect(apkJobTag(github)).toBe(`t3-apk-update/1 ${LEGACY}`);
    expect(parseApkJobTag(`t3-apk-update/1 ${LEGACY}`)).toEqual(github);
    expect(parseApkJobTag(`t3-apk-update/1 ${LEGACY.replace("true", "false")}`)).toBeNull();
    for (const tag of [
      "",
      "t3-apk-update",
      "t3-apk-update:wifi",
      "t3-apk-update/1 {",
      "t3-apk-update/1 null",
    ]) {
      expect(parseApkJobTag(tag)).toBeNull();
    }
  });

  it("缺字段或类型不对都不认，GitHub 来源必须有大小和摘要", () => {
    const tag = (fields: object) => apkJobTag({ ...github, ...fields } as ApkTarget);
    const tried = ["https://x.example/apk/latest.json"];
    expect(parseApkJobTag(tag({ tried }))).toEqual({ ...github, tried });
    expect(parseApkJobTag(tag({ source: "computer", integrity: null }))).not.toBeNull();
    for (const bad of [
      { integrity: null },
      { integrity: undefined },
      { integrity: { size: 3 } },
      { integrity: { size: "3", sha256: SHA256 } },
      { versionCode: "101" },
      { versionCode: undefined },
      { source: "elsewhere" },
      { source: "computer", integrity: undefined },
      { url: undefined },
      { url: "file:///x.apk" },
      { tried: "https://x.example" },
      { tried: [1] },
    ]) {
      expect(parseApkJobTag(tag(bad)), JSON.stringify(bad)).toBeNull();
    }
  });

  it("设置文件只取已下好的包，自动下好的也算；开关等一律不看，坏文件当没有", () => {
    const old = { ...github, manual: false };
    for (const autoUpdate of [true, false]) {
      const text = JSON.stringify({ autoUpdate, ready: old, attempted: 102, dismissed: 102 });
      expect(parseReadyApk(text)).toEqual(github);
    }
    for (const text of ["", "{", "null", "[]", "{}", '{"ready":null}', '{"ready":{"url":"x"}}']) {
      expect(parseReadyApk(text), text).toBeNull();
    }
  });

  it("内容不同的同版本用不同的文件名", () => {
    const names = [github, { ...github, integrity: other }, { ...github, integrity: null }].map(
      apkPackageName,
    );
    expect(new Set(names).size).toBe(3);
    for (const name of names) expect(name).toMatch(/^[\w.-]+\.apk$/);
  });
});

describe("核对与交给安装器", () => {
  it("核对不过就删掉，删不掉也是同一结论", async () => {
    const remove = vi.fn(() => {
      throw new Error("UnableToDeleteException");
    });
    const file = { uri: "x", exists: true, size: 3, digest: async () => SHA256, delete: remove };
    await expect(verifiedApk(file, { size: 3, sha256: SHA256 })).resolves.toBe(true);
    await expect(verifiedApk({ ...file, exists: false }, null)).resolves.toBe(false);
    expect(remove).not.toHaveBeenCalled();
    await expect(verifiedApk(file, { size: 4, sha256: SHA256 })).resolves.toBe(false);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("用安装包类型打开安装器", async () => {
    const openFile = vi.fn(async () => {});
    await openApkInstaller("file:///a.apk", async () => ({ openFile }));
    expect(openFile).toHaveBeenCalledWith(
      "file:///a.apk",
      "application/vnd.android.package-archive",
    );
  });
});
