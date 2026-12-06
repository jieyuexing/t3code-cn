export const APK_MIME_TYPE = "application/vnd.android.package-archive";

export interface ApkManifest {
  readonly file: string;
  readonly versionCode: number;
}

interface ConnectionAddress {
  readonly httpBaseUrl: string;
  readonly target: { readonly _tag: string };
}

/** 出包目录经 tailscale serve 挂在 T3 服务端同一主机的 `/apk` 下；relay 主机不是用户自己的电脑。 */
export function apkManifestUrls(connections: ReadonlyArray<ConnectionAddress>): string[] {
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

/** 服务没开时同一路径可能落到 T3 服务端，回 HTML 或 404，所以只认严格的清单。 */
export function parseApkManifest(text: string): ApkManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { file, versionCode } = value as Record<string, unknown>;
  if (typeof file !== "string" || !/^[\w.-]+\.apk$/.test(file)) return null;
  if (typeof versionCode !== "number" || !Number.isSafeInteger(versionCode) || versionCode <= 0) {
    return null;
  }
  return { file, versionCode };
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

/** expo-file-system 的下载在非 2xx 时报 `response has status: <code>`。 */
export function isApkServiceDown(cause: unknown): boolean {
  const text = cause instanceof Error ? cause.message : String(cause);
  return /status: (404|502|503|504)\b/.test(text);
}
