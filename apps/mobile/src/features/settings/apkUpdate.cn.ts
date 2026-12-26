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
  | { readonly kind: "ready"; readonly uri: string }
  | { readonly kind: "download-failed" }
  | { readonly kind: "corrupt" }
  | { readonly kind: "cancelled" };

export type ApkUpdateOutcome =
  | ApkDownload
  | { readonly kind: "current"; readonly versionCode: number }
  | { readonly kind: "unreachable" };

interface ApkFile {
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
): Promise<ApkManifest | null> {
  const attempt = new AbortController();
  const abort = () => attempt.abort();
  const timeout = setTimeout(abort, MANIFEST_TIMEOUT_MS);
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

let downloadSequence = 0;

/**
 * 下载并核对一个包。只有下载这一步出错算 `download-failed`；`createFile` 的本地错误照常抛出。
 * `createFile` 先清掉以前留下的，再返回本次要写的文件。
 */
export async function downloadApkPackage<F extends ApkFile>(input: {
  readonly url: string;
  readonly manifest: ApkManifest;
  readonly signal: AbortSignal;
  readonly createFile: (name: string) => F;
  readonly fetchFile: (url: string, file: F) => Promise<unknown>;
  readonly onVerifying: () => void;
}): Promise<ApkDownload> {
  // 调用前要先装载文件模块，期间可能已离开页面，旧请求不能再动缓存。
  if (input.signal.aborted) return { kind: "cancelled" };
  // 每次下载用自己的文件名，晚结束的旧请求删不到新请求的包。
  const file = input.createFile(`${++downloadSequence}-${input.manifest.file}`);
  let verified = false;
  try {
    try {
      await input.fetchFile(input.url, file);
    } catch {
      return { kind: "download-failed" };
    }
    input.onVerifying();
    verified = await matchesApkIntegrity(file, input.manifest.integrity);
    return verified ? { kind: "ready", uri: file.uri } : { kind: "corrupt" };
  } finally {
    // 取消、失败和校验不过的包不留到下次。
    if (!verified) discard(file);
  }
}

function discard(file: ApkFile): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // 删不掉也不能改变本次结论；下次下载前整个目录还会再清一次。
  }
}

export async function openApkInstaller(
  uri: string,
  signal: AbortSignal,
  load: () => Promise<{ openFile(uri: string, mimeType: string): Promise<void> }>,
): Promise<void> {
  const controls = await load();
  // 装载模块要等一拍，期间可能已离开页面。
  if (signal.aborted) return;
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
 * 前面来源公布的大小和摘要同样约束后面来源的同版本包。
 */
export async function findApkUpdate(input: {
  readonly urls: ReadonlyArray<string>;
  readonly installedBuild: string | null;
  readonly signal: AbortSignal;
  readonly loadManifest: (url: string, signal: AbortSignal) => Promise<ApkManifest | null>;
  readonly download: (url: string, manifest: ApkManifest) => Promise<ApkDownload>;
}): Promise<ApkUpdateOutcome> {
  const published = new Map<number, ApkIntegrity>();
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
    const integrity = published.get(manifest.versionCode) ?? manifest.integrity;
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
