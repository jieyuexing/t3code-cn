import { describe, expect, it } from "vite-plus/test";

import {
  apkDownloadPercent,
  apkDownloadUrl,
  apkManifestUrls,
  isApkNewer,
  isApkServiceDown,
  parseApkManifest,
} from "./apkUpdate.cn";

const direct = (httpBaseUrl: string) => ({
  httpBaseUrl,
  target: { _tag: "PrimaryConnectionTarget" },
});

describe("App 内更新 APK", () => {
  it("从已连接环境推出清单地址：取主机根、去重、跳过 relay 与坏地址", () => {
    expect(
      apkManifestUrls([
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
    ).toEqual([
      "https://host.example.ts.net/apk/latest.json",
      "http://192.168.1.20:3773/apk/latest.json",
    ]);
    expect(apkManifestUrls([])).toEqual([]);
  });

  it("只认严格的 latest.json", () => {
    expect(
      parseApkManifest('{"file":"t3code-fork-0.1.0-26120612-abc1234.apk","versionCode":26120612}'),
    ).toEqual({
      file: "t3code-fork-0.1.0-26120612-abc1234.apk",
      versionCode: 26120612,
    });
    expect(parseApkManifest("<!doctype html><html></html>")).toBeNull();
    expect(parseApkManifest("null")).toBeNull();
    expect(parseApkManifest('{"file":"../x.apk","versionCode":1}')).toBeNull();
    expect(parseApkManifest('{"file":"https://evil.example/x.apk","versionCode":1}')).toBeNull();
    expect(parseApkManifest('{"file":"x.zip","versionCode":1}')).toBeNull();
    expect(parseApkManifest('{"file":"x.apk","versionCode":"26120612"}')).toBeNull();
    expect(parseApkManifest('{"file":"x.apk","versionCode":0}')).toBeNull();
  });

  it("下载地址与清单同目录，文件名转义", () => {
    expect(apkDownloadUrl("https://h.example/apk/latest.json", "a b.apk")).toBe(
      "https://h.example/apk/a%20b.apk",
    );
  });

  it("按 versionCode 数值比较，本机读不出时当作可更新", () => {
    const manifest = { file: "x.apk", versionCode: 26120612 };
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

  it("下载中途服务关掉按服务没开提示", () => {
    expect(isApkServiceDown(new Error("response has status: 502"))).toBe(true);
    expect(isApkServiceDown(new Error("response has status: 404"))).toBe(true);
    expect(isApkServiceDown(new Error("response has status: 500"))).toBe(false);
    expect(isApkServiceDown(new Error("timeout"))).toBe(false);
  });
});
