import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  apkDownloadPercent,
  apkDownloadUrl,
  apkManifestUrls,
  type ApkDownload,
  type ApkManifest,
  downloadApkPackage,
  fetchApkManifest,
  findApkUpdate,
  isApkNewer,
  matchesApkIntegrity,
  openApkInstaller,
  parseApkManifest,
  RELEASE_MANIFEST_URL,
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

  it("GitHub 排第一，电脑备用地址取主机根、去重、跳过 relay 与坏地址", () => {
    expect(
      apkManifestUrls(
        [
          direct("https://host.example.ts.net/"),
          direct("https://host.example.ts.net/some/base"),
          direct("http://192.168.1.20:3773"),
          {
            httpBaseUrl: "https://relay.example.com/env/1",
            target: { _tag: "RelayConnectionTarget" },
          },
          direct("not a url"),
          direct("file:///data/x"),
        ],
        true,
      ),
    ).toEqual([RELEASE_MANIFEST_URL, COMPUTER_URL, "http://192.168.1.20:3773/apk/latest.json"]);
    expect(apkManifestUrls([], true)).toEqual([RELEASE_MANIFEST_URL]);
  });

  it("非品牌版不查 GitHub，只用已连接电脑", () => {
    expect(apkManifestUrls([direct("https://host.example.ts.net/")], false)).toEqual([
      COMPUTER_URL,
    ]);
    expect(apkManifestUrls([], false)).toEqual([]);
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
    const manifest = { file: "x.apk", versionCode: 26120612, integrity: null };
    expect(isApkNewer(manifest, "26120518")).toBe(true);
    expect(isApkNewer(manifest, "26120612")).toBe(false);
    expect(isApkNewer(manifest, "26120700")).toBe(false);
    expect(isApkNewer(manifest, null)).toBe(true);
    expect(isApkNewer(manifest, "dev")).toBe(true);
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

describe("按来源顺序找更新", () => {
  const published = { size: 3, sha256: SHA256 };
  type Listed = { readonly versionCode: number; readonly integrity?: ApkManifest["integrity"] };

  function run(
    sources: { readonly github: number | null; readonly computer: Listed | null },
    download: (url: string, manifest: ApkManifest) => Promise<ApkDownload> = async (url) => ({
      kind: "ready",
      uri: url,
    }),
    request = new AbortController(),
  ) {
    const asked: string[] = [];
    const outcome = findApkUpdate({
      urls: [RELEASE_MANIFEST_URL, COMPUTER_URL],
      installedBuild: "100",
      signal: request.signal,
      loadManifest: async (url) => {
        asked.push(url);
        const listed =
          url !== RELEASE_MANIFEST_URL
            ? sources.computer
            : sources.github === null
              ? null
              : { versionCode: sources.github, integrity: published };
        return listed === null
          ? null
          : {
              file: `yuezhan-${listed.versionCode}.apk`,
              versionCode: listed.versionCode,
              integrity: listed.integrity ?? null,
            };
      },
      download,
    });
    return { asked, outcome };
  }

  const computerApk = "https://host.example.ts.net/apk/yuezhan-101.apk";
  const githubDrops = () =>
    vi.fn(async (url: string, _manifest: ApkManifest): Promise<ApkDownload> =>
      url.startsWith("https://github.com/")
        ? { kind: "download-failed" }
        : { kind: "ready", uri: url },
    );

  it("GitHub 有清单时只认它，已是最新显示本机版本号，也不再问电脑", async () => {
    const newer = run({ github: 101, computer: { versionCode: 102 } });
    await expect(newer.outcome).resolves.toMatchObject({ kind: "ready" });
    expect(newer.asked).toEqual([RELEASE_MANIFEST_URL]);
    const current = run({ github: 99, computer: { versionCode: 102 } });
    await expect(current.outcome).resolves.toEqual({ kind: "current", versionCode: 100 });
    expect(current.asked).toEqual([RELEASE_MANIFEST_URL]);
  });

  it("GitHub 清单拿不到时照常用电脑旧清单，都拿不到时报连不上", async () => {
    const download = vi.fn(async (url: string, _manifest: ApkManifest): Promise<ApkDownload> => {
      return { kind: "ready", uri: url };
    });
    await expect(
      run({ github: null, computer: { versionCode: 101 } }, download).outcome,
    ).resolves.toEqual({ kind: "ready", uri: computerApk });
    expect(download.mock.calls[0]?.[1].integrity).toBeNull();
    await expect(run({ github: null, computer: null }).outcome).resolves.toEqual({
      kind: "unreachable",
    });
  });

  it("下载内容校验不过就停，不换下一个来源", async () => {
    const corrupt = run({ github: 101, computer: { versionCode: 101 } }, async () => ({
      kind: "corrupt",
    }));
    await expect(corrupt.outcome).resolves.toEqual({ kind: "corrupt" });
    expect(corrupt.asked).toEqual([RELEASE_MANIFEST_URL]);
  });

  it("GitHub 下载断了，电脑上的同版本沿用 GitHub 的大小和摘要", async () => {
    for (const integrity of [null, { size: 9, sha256: "b".repeat(64) }]) {
      const download = githubDrops();
      await run({ github: 101, computer: { versionCode: 101, integrity } }, download).outcome;
      expect(download.mock.calls[1]?.[1].integrity).toEqual(published);
    }
    const other = githubDrops();
    await expect(
      run({ github: 102, computer: { versionCode: 101 } }, other).outcome,
    ).resolves.toEqual({ kind: "ready", uri: computerApk });
    expect(other.mock.calls[1]?.[1].integrity).toBeNull();
  });

  it("已知有新版时，电脑上的旧版本不能算已是最新，也不会装回去", async () => {
    const download = githubDrops();
    await expect(
      run({ github: 102, computer: { versionCode: 99 } }, download).outcome,
    ).resolves.toEqual({ kind: "download-failed" });
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("取消后不再换来源", async () => {
    const request = new AbortController();
    const download = vi.fn(async (): Promise<ApkDownload> => {
      request.abort();
      return { kind: "download-failed" };
    });
    const cancelled = run({ github: 102, computer: { versionCode: 101 } }, download, request);
    await expect(cancelled.outcome).resolves.toEqual({ kind: "cancelled" });
    expect(cancelled.asked).toEqual([RELEASE_MANIFEST_URL]);
  });
});

describe("下载与交给安装器", () => {
  const manifest = {
    file: "yuezhan-101.apk",
    versionCode: 101,
    integrity: { size: 3, sha256: SHA256 },
  };

  /** 内存里的缓存目录，和真实实现一样在建新文件前清空。 */
  function cache(digest = SHA256, remove: (name: string) => void = () => {}) {
    const files = new Set<string>();
    const createFile = vi.fn((name: string) => {
      files.clear();
      return {
        uri: name,
        size: 3,
        get exists() {
          return files.has(name);
        },
        digest: async () => digest,
        delete: () => {
          remove(name);
          files.delete(name);
        },
      };
    });
    return { files, createFile };
  }

  function download(
    store: ReturnType<typeof cache>,
    fetchFile: () => Promise<void> = async () => {},
    signal = new AbortController().signal,
  ) {
    return downloadApkPackage({
      url: apkDownloadUrl(RELEASE_MANIFEST_URL, manifest.file),
      manifest,
      signal,
      createFile: store.createFile,
      fetchFile: async (_url, file) => {
        store.files.add(file.uri);
        await fetchFile();
      },
      onVerifying: () => {},
    });
  }

  const find = (store: ReturnType<typeof cache>, asked: string[]) =>
    findApkUpdate({
      urls: [RELEASE_MANIFEST_URL, COMPUTER_URL],
      installedBuild: "100",
      signal: new AbortController().signal,
      loadManifest: async (url) => {
        asked.push(url);
        return manifest;
      },
      download: () => download(store),
    });

  it("校验不过的包删不掉时，仍报校验失败，不换下一个来源", async () => {
    const store = cache("b".repeat(64), () => {
      throw new Error("UnableToDeleteException");
    });
    const asked: string[] = [];
    await expect(find(store, asked)).resolves.toEqual({ kind: "corrupt" });
    expect(asked).toEqual([RELEASE_MANIFEST_URL]);
  });

  it("本地建文件失败直接抛出，不当成下载断了去换来源", async () => {
    const store = cache();
    store.createFile.mockImplementation(() => {
      throw new Error("UnableToDeleteException");
    });
    const asked: string[] = [];
    await expect(find(store, asked)).rejects.toThrow("UnableToDeleteException");
    expect(asked).toEqual([RELEASE_MANIFEST_URL]);
  });

  it("晚结束的旧请求只删自己的文件", async () => {
    const store = cache();
    const held = Promise.withResolvers<void>();
    const old = download(store, () => held.promise);
    const next = await download(store);
    held.reject(new Error("reset"));
    await expect(old).resolves.toEqual({ kind: "download-failed" });
    expect(next.kind).toBe("ready");
    expect([...store.files]).toEqual([next.kind === "ready" ? next.uri : null]);
  });

  it("下载断了不留半截文件", async () => {
    const store = cache();
    await expect(
      download(store, async () => {
        throw new Error("reset");
      }),
    ).resolves.toEqual({ kind: "download-failed" });
    expect(store.files.size).toBe(0);
  });

  it("装载文件模块期间已取消的请求不动缓存", async () => {
    const store = cache();
    const request = new AbortController();
    request.abort();
    await expect(download(store, undefined, request.signal)).resolves.toEqual({
      kind: "cancelled",
    });
    expect(store.createFile).not.toHaveBeenCalled();
  });

  it("装载安装器期间取消就不打开", async () => {
    const openFile = vi.fn(async () => {});
    const request = new AbortController();
    await openApkInstaller("file:///a.apk", request.signal, async () => ({ openFile }));
    expect(openFile).toHaveBeenCalledWith(
      "file:///a.apk",
      "application/vnd.android.package-archive",
    );
    openFile.mockClear();
    await openApkInstaller("file:///a.apk", request.signal, async () => {
      request.abort();
      return { openFile };
    });
    expect(openFile).not.toHaveBeenCalled();
  });
});
