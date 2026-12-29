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

export type ApkSource = "github" | "computer";

/** 正在追的那个包；同一时间只有一个。 */
export interface ApkTarget {
  readonly versionCode: number;
  readonly integrity: ApkIntegrity | null;
  readonly source: ApkSource;
  readonly url: string;
  /** GitHub 的包改从电脑下时，这次点击已经问过的电脑；跟着系统任务走，重启后也不重复试。 */
  readonly tried?: ReadonlyArray<string>;
}

/** 清单里写的那个包。 */
export type ApkFound = Omit<ApkTarget, "tried">;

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

/** 出包目录经 tailscale serve 挂在电脑的 `/apk` 下；relay 主机不是用户自己的电脑。 */
export function computerManifestUrls(connections: ReadonlyArray<ConnectionAddress>): string[] {
  const urls = new Set<string>();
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

const isPositiveInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

function isApkIntegrity(value: unknown): value is ApkIntegrity {
  const { size, sha256 } = (value ?? {}) as Record<string, unknown>;
  return isPositiveInteger(size) && typeof sha256 === "string" && /^[0-9a-f]{64}$/.test(sha256);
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
  if (!isPositiveInteger(versionCode)) return null;
  if (release && file !== `yuezhan-${versionCode}.apk`) return null;
  if (size === undefined && sha256 === undefined) {
    return release ? null : { file, versionCode, integrity: null };
  }
  const integrity = { size, sha256 };
  return isApkIntegrity(integrity) ? { file, versionCode, integrity } : null;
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
export function isApkNewer(versionCode: number, installedBuild: string | null): boolean {
  const installed = Number(installedBuild);
  return !installedBuild || !Number.isSafeInteger(installed) || versionCode > installed;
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

/** 文件名带上大小和摘要：同版本重新发布时，新旧两个包不会互相顶替。 */
export function apkPackageName({ versionCode, integrity }: ApkTarget): string {
  const content = integrity ? `${integrity.size}-${integrity.sha256.slice(0, 16)}` : "unverified";
  return `${versionCode}-${content}.apk`;
}

/** 写进系统下载任务的身份；格式变了就改版本号，旧任务会因认不出而被移除。 */
const JOB_TAG = "t3-apk-update/1 ";

/**
 * `manual` 恒为真：26122907 用它区分用户点的和自动下的，写法要一致才接得上它留下的任务。
 */
export function apkJobTag({ versionCode, integrity, source, url, tried }: ApkTarget): string {
  return JOB_TAG + JSON.stringify({ versionCode, integrity, source, url, manual: true, tried });
}

/** 自动下的、字段不全或类型不对的都不认，由调用方当作认不出的任务移除。 */
export function parseApkJobTag(tag: string): ApkTarget | null {
  if (!tag.startsWith(JOB_TAG)) return null;
  const value = parseJson(tag.slice(JOB_TAG.length));
  return value?.manual === true ? parseApkTarget(value) : null;
}

/** 设置文件里只认已下好的目标；26122907 写的自动更新开关等其余内容一律不看。 */
export function parseReadyApk(text: string): ApkTarget | null {
  return parseApkTarget(parseJson(text)?.ready);
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseApkTarget(value: unknown): ApkTarget | null {
  const { versionCode, integrity, source, url, tried } = (value ?? {}) as Record<string, unknown>;
  if (!isPositiveInteger(versionCode)) return null;
  if (source !== "github" && source !== "computer") return null;
  // 只有电脑的旧清单可以没有摘要。
  if (!isApkIntegrity(integrity) && !(source === "computer" && integrity === null)) return null;
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) return null;
  if (tried === undefined) return { versionCode, integrity, source, url };
  if (!Array.isArray(tried) || !tried.every((item) => typeof item === "string")) return null;
  return { versionCode, integrity, source, url, tried };
}

/** 清单里的是不是同一个包；没写摘要的先当是，下完仍按 `target` 的摘要核对。 */
export function isSameApk(found: ApkFound, target: ApkTarget): boolean {
  const { versionCode, integrity } = found;
  return (
    versionCode === target.versionCode &&
    (integrity === null ||
      (integrity.size === target.integrity?.size && integrity.sha256 === target.integrity.sha256))
  );
}

/** 用户点了检查、读到清单后，手上下好的包（没有则为 `null`）怎么办。 */
export function planApkUpdate({
  found,
  installedBuild,
  current,
}: {
  readonly found: ApkFound;
  readonly installedBuild: string | null;
  readonly current: ApkTarget | null;
}): "keep" | "drop" | "aim" {
  if (current) {
    if (isSameApk(found, current)) return "keep";
    // 退回旧版只在原来的来源说了才算；同版本内容不同时以 GitHub 为准。
    const ahead = found.versionCode - current.versionCode;
    if (
      found.source !== current.source &&
      (ahead < 0 || (ahead === 0 && found.source !== "github"))
    )
      return "keep";
  }
  return isApkNewer(found.versionCode, installedBuild) ? "aim" : "drop";
}

/** 核对不过的删掉，不留到下次。 */
export async function verifiedApk(file: ApkFile, integrity: ApkIntegrity | null): Promise<boolean> {
  if (!file.exists) return false;
  if (await matchesApkIntegrity(file, integrity)) return true;
  try {
    file.delete();
  } catch {
    // 删不掉也不能改变结论。
  }
  return false;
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
