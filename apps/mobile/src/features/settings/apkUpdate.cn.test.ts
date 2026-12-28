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

describe("拿清单决定当前目标的去留", () => {
  const found = (versionCode: number, fields: Partial<ApkTarget> = {}) => ({
    versionCode,
    integrity: { size: 3, sha256: SHA256 },
    source: "github" as const,
    url: `https://x.example/yuezhan-${versionCode}.apk`,
    ...fields,
  });
  const base = {
    installedBuild: "100",
    clicked: false,
    autoUpdate: true,
    dismissed: 0,
  };
  const auto = { ...found(101), manual: false };
  const computer = { ...found(102, { source: "computer" }), manual: true };
  const other = { size: 3, sha256: "b".repeat(64) };

  it.each([
    ["读不到什么都不改", null, auto, {}, "keep"],
    ["没有新版", found(100), auto, {}, "drop"],
    ["不降级", found(99), null, { clicked: true }, "drop"],
    ["三项都相同", found(101), auto, { autoUpdate: false }, "keep"],
    ["摘要变了", found(101, { integrity: other }), auto, {}, "aim"],
    ["大小变了", found(101, { integrity: { ...other, sha256: SHA256, size: 4 } }), auto, {}, "aim"],
    ["版本变了", found(103), auto, {}, "aim"],
    ["换版时开关关着", found(103), { ...auto, manual: true }, { autoUpdate: false }, "drop"],
    ["换成取消过的版本", found(103), auto, { dismissed: 103 }, "drop"],
    ["退回比取消过的更低的版本", found(102), auto, { dismissed: 103 }, "drop"],
    [
      "用户点了就不管开关和取消过",
      found(103),
      null,
      { clicked: true, autoUpdate: false, dismissed: 103 },
      "aim",
    ],
    ["电脑的包比 GitHub 新", found(101), computer, {}, "keep"],
    ["电脑的包，GitHub 没有新版", found(100), computer, {}, "keep"],
    ["电脑的包和 GitHub 一样", found(102), computer, {}, "confirm"],
    ["电脑的包和 GitHub 同版不同摘要", found(102, { integrity: other }), computer, {}, "aim"],
    ["电脑的包没有摘要", found(102), { ...computer, integrity: null }, {}, "aim"],
    ["电脑的包，GitHub 更高", found(103), computer, {}, "aim"],
  ] as const)("%s", (_name, manifest, current, fields, kind) => {
    const plan = planApkUpdate({ ...base, found: manifest, current, ...fields });
    expect(plan.kind).toBe(kind);
    if (plan.kind === "aim") {
      expect(plan.target).toEqual({ ...manifest, manual: "clicked" in fields });
    }
  });

  it("系统任务的身份标记能原样读回，别的格式都不认", () => {
    expect(parseApkJobTag(apkJobTag(computer))).toEqual(computer);
    for (const tag of ["", "t3-apk-update", "t3-apk-update:wifi", "t3-apk-update/1 {"]) {
      expect(parseApkJobTag(tag)).toBeNull();
    }
  });

  it("身份标记缺字段或类型不对都不认，GitHub 来源必须有大小和摘要", () => {
    const tag = (fields: object) => apkJobTag({ ...auto, ...fields } as ApkTarget);
    for (const good of [{}, { tried: ["https://x.example/apk/latest.json"] }]) {
      expect(parseApkJobTag(tag(good))).toEqual({ ...auto, ...good });
    }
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
      { manual: undefined },
      { tried: "https://x.example" },
      { tried: [1] },
    ]) {
      expect(parseApkJobTag(tag(bad)), JSON.stringify(bad)).toBeNull();
    }
    expect(parseApkJobTag("t3-apk-update/1 null")).toBeNull();
  });

  it("内容不同的同版本用不同的文件名", () => {
    const names = [auto, { ...auto, integrity: other }, { ...auto, integrity: null }].map(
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
