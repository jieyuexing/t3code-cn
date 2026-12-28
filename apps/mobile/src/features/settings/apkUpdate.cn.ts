import { beginForegroundHandoff } from "../../lib/foreground-handoff";

export const APK_MIME_TYPE = "application/vnd.android.package-archive";

export const RELEASE_MANIFEST_URL =
  "https://github.com/jieyuexing/t3code-cn-build/releases/download/android-latest/latest.json";

const MANIFEST_TIMEOUT_MS = 10_000;

export interface ApkIntegrity {
  readonly size: number;
  readonly sha256: string;
}

export interface ApkManifest {
  readonly file: string;
  readonly versionCode: number;
  /** 旧的电脑清单不带大小和摘要。 */
  readonly integrity: ApkIntegrity | null;
}

export type ApkDownload =
  | { readonly kind: "ready"; readonly uri: string; readonly manifest: ApkManifest }
  | { readonly kind: "download-failed" }
  | { readonly kind: "corrupt" }
  | { readonly kind: "cancelled" };

export type ApkUpdateOutcome =
  | ApkDownload
  | { readonly kind: "current"; readonly versionCode: number }
  | { readonly kind: "unreachable" };

export interface ApkFile {
  readonly uri: string;
  readonly exists: boolean;
  readonly size: number;
  digest(algorithm: "SHA-256"): Promise<string>;
  delete(): void;
}

interface ConnectionAddress {
  readonly httpBaseUrl: string;
  readonly target: { readonly _tag: string };
}

/**
 * `includeRelease` 时 GitHub 在前，只给自建品牌版开；出包目录经 tailscale serve 挂在电脑的 `/apk` 下，
 * relay 主机不是用户自己的电脑。
 */
export function apkManifestUrls(
  connections: ReadonlyArray<ConnectionAddress>,
  includeRelease: boolean,
): string[] {
  const urls = new Set<string>(includeRelease ? [RELEASE_MANIFEST_URL] : []);
  for (const connection of connections) {
    if (connection.target._tag === "RelayConnectionTarget") continue;
    const origin = httpOrigin(connection.httpBaseUrl);
    if (origin) urls.add(`${origin}/apk/latest.json`);
  }
  return [...urls];
}

/** React Native 的 URL 不校验输入，坏地址得到空 origin 而不是抛错。 */
function httpOrigin(url: string): string | null {
  try {
    const { origin } = new URL(url);
    return /^https?:\/\/[^/]+$/.test(origin) ? origin : null;
  } catch {
    return null;
  }
}

/**
 * 服务没开时同一路径可能落到 T3 服务端，回 HTML 或 404，所以只认严格的清单。
 * `release` 是 GitHub 清单，必须带大小和摘要，文件名由 versionCode 决定。
 */
export function parseApkManifest(text: string, release = false): ApkManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { file, versionCode, size, sha256 } = value as Record<string, unknown>;
  if (typeof file !== "string" || !/^[\w.-]+\.apk$/.test(file)) return null;
  if (typeof versionCode !== "number" || !Number.isSafeInteger(versionCode) || versionCode <= 0) {
    return null;
  }
  if (release && file !== `yuezhan-${versionCode}.apk`) return null;
  if (size === undefined && sha256 === undefined) {
    return release ? null : { file, versionCode, integrity: null };
  }
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) return null;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  return { file, versionCode, integrity: { size, sha256 } };
}

/** 不带凭据。连不上 GitHub 时请求可能一直挂着，限时放弃才轮得到下一个来源。 */
export async function fetchApkManifest(
  url: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
  /** 安卓后台时 JS 定时器停摆，限时要靠原生计时。 */
  deadline?: (milliseconds: number) => Promise<void>,
): Promise<ApkManifest | null> {
  const attempt = new AbortController();
  const abort = () => attempt.abort();
  const timeout = setTimeout(abort, MANIFEST_TIMEOUT_MS);
  void deadline?.(MANIFEST_TIMEOUT_MS).then(abort);
  signal.addEventListener("abort", abort);
  try {
    const response = await request(url, {
      signal: attempt.signal,
      credentials: "omit",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!response.ok) return null;
    return parseApkManifest(await response.text(), url === RELEASE_MANIFEST_URL);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export function apkDownloadUrl(manifestUrl: string, file: string): string {
  return `${manifestUrl.slice(0, manifestUrl.lastIndexOf("/") + 1)}${encodeURIComponent(file)}`;
}

/** 本机版本号读不出来时当作可更新，免得装不上新包。 */
export function isApkNewer(manifest: ApkManifest, installedBuild: string | null): boolean {
  const installed = Number(installedBuild);
  return !installedBuild || !Number.isSafeInteger(installed) || manifest.versionCode > installed;
}

export function apkDownloadPercent(bytesWritten: number, totalBytes: number): number | null {
  return totalBytes > 0 ? Math.min(100, Math.floor((bytesWritten * 100) / totalBytes)) : null;
}

/** 摘要由原生代码分块计算，APK 不进 JS 内存。 */
export async function matchesApkIntegrity(
  file: { readonly size: number; digest(algorithm: "SHA-256"): Promise<string> },
  integrity: ApkIntegrity | null,
): Promise<boolean> {
  if (integrity === null) return true;
  try {
    return file.size === integrity.size && (await file.digest("SHA-256")) === integrity.sha256;
  } catch {
    return false;
  }
}

/** 同一版本在各来源是同一个文件，按版本号认领，换来源也能接着下。 */
export function apkPackageName(versionCode: number): string {
  return `${versionCode}.apk`;
}

/** 下好且核对通过的包直接用；核对不过的删掉，不留到下次。 */
export async function verifiedApk(file: ApkFile, integrity: ApkIntegrity | null): Promise<boolean> {
  if (!file.exists) return false;
  if (await matchesApkIntegrity(file, integrity)) return true;
  try {
    file.delete();
  } catch {
    // 删不掉也不能改变结论；下次下载前原生侧还会清旧包。
  }
  return false;
}

/**
 * 取得一个版本的包：缓存里核对通过就直接用，否则下载（系统下载器负责续传）再核对。
 * 下载器只用 `failed` 表示网络下不来（可以换来源）；本机错误抛出，不换来源。
 */
export async function downloadApkPackage(input: {
  readonly manifest: ApkManifest;
  readonly signal: AbortSignal;
  readonly file: (name: string) => ApkFile;
  readonly fetchFile: (name: string) => Promise<"done" | "failed" | "cancelled">;
  readonly onVerifying: () => void;
}): Promise<ApkDownload> {
  // 调用前要先装载原生模块，期间可能已取消，旧请求不能再动缓存。
  if (input.signal.aborted) return { kind: "cancelled" };
  const name = apkPackageName(input.manifest.versionCode);
  const file = input.file(name);
  const ready: ApkDownload = { kind: "ready", uri: file.uri, manifest: input.manifest };
  if (file.exists) input.onVerifying();
  if (await verifiedApk(file, input.manifest.integrity)) return ready;
  // 核对旧缓存期间可能已取消或关掉开关，不能再发起下载。
  if (input.signal.aborted) return { kind: "cancelled" };
  const result = await input.fetchFile(name);
  if (result === "cancelled") return { kind: "cancelled" };
  if (result === "failed") return { kind: "download-failed" };
  input.onVerifying();
  return (await verifiedApk(file, input.manifest.integrity)) ? ready : { kind: "corrupt" };
}

export async function openApkInstaller(
  uri: string,
  load: () => Promise<{ openFile(uri: string, mimeType: string): Promise<void> }>,
): Promise<void> {
  const controls = await load();
  // 安卓切到安装器会报后台，期间不能拆连接。
  const endHandoff = beginForegroundHandoff();
  try {
    await controls.openFile(uri, APK_MIME_TYPE);
  } finally {
    endHandoff();
  }
}

/**
 * 按来源顺序取第一个可用的清单；有新版但下载断了才试下一个来源，下到的内容校验不过就停。
 * 同版本的大小和摘要以 GitHub 为先，其次是以前见过的和前面来源公布的。
 */
export async function findApkUpdate(input: {
  readonly urls: ReadonlyArray<string>;
  readonly installedBuild: string | null;
  readonly signal: AbortSignal;
  /** 以前见过的版本摘要。 */
  readonly known?: ReadonlyArray<{
    readonly versionCode: number;
    readonly integrity: ApkIntegrity | null;
  } | null>;
  readonly loadManifest: (url: string, signal: AbortSignal) => Promise<ApkManifest | null>;
  readonly download: (url: string, manifest: ApkManifest) => Promise<ApkDownload>;
}): Promise<ApkUpdateOutcome> {
  const published = new Map<number, ApkIntegrity>();
  for (const entry of input.known ?? []) {
    if (entry?.integrity) published.set(entry.versionCode, entry.integrity);
  }
  let downloadFailed = false;
  for (const url of input.urls) {
    const manifest = await input.loadManifest(url, input.signal);
    if (input.signal.aborted) return { kind: "cancelled" };
    if (manifest === null) continue;
    if (!isApkNewer(manifest, input.installedBuild)) {
      // 前面的来源已经报过有新版时，这个旧版本号不能当作「已是最新」。
      if (downloadFailed) continue;
      // 走到这里本机版本号一定读得出；远端可能更旧，界面要显示本机的。
      return { kind: "current", versionCode: Number(input.installedBuild) };
    }
    const integrity =
      (url === RELEASE_MANIFEST_URL ? manifest.integrity : null) ??
      published.get(manifest.versionCode) ??
      manifest.integrity;
    if (integrity) published.set(manifest.versionCode, integrity);
    const result = await input.download(apkDownloadUrl(url, manifest.file), {
      ...manifest,
      integrity,
    });
    if (input.signal.aborted) return { kind: "cancelled" };
    if (result.kind !== "download-failed") return result;
    downloadFailed = true;
  }
  return { kind: downloadFailed ? "download-failed" : "unreachable" };
}
