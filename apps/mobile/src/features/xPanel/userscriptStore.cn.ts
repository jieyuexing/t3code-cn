import { msg } from "gt-react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";

import { hubRequest } from "./browserHub.cn";
import {
  deleteStored,
  readStoredJson,
  readStoredText,
  writeStoredJson,
  writeStoredText,
} from "./browserStorage.cn";
import {
  defaultEnabled,
  diffLibrary,
  parseUserscriptList,
  type InjectableScript,
  type ScriptChange,
  type UserscriptMeta,
} from "./userscripts.cn";

// 脚本库在电脑上；手机缓存一份，离线照常注入。源码按 sha256 增量下载，GM 存值按脚本 id 存一份文件。
const INDEX_FILE = "userscripts.json";
const VALUES_FILE = "userscript-values.json";
const sourceFile = (meta: UserscriptMeta) => `userscript-${meta.fileName}`;
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export interface UserscriptLibrary {
  readonly scripts: ReadonlyArray<UserscriptMeta>;
  /** 用户手动拨过的开关；没拨过的按 defaultEnabled。 */
  readonly overrides: Readonly<Record<string, boolean>>;
}

export type GmValues = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export const isEnabled = (library: UserscriptLibrary, meta: UserscriptMeta) =>
  library.overrides[meta.id] ?? defaultEnabled(meta);

export function loadLibrary(): UserscriptLibrary {
  const raw = readStoredJson(INDEX_FILE) as Record<string, unknown> | null;
  const scripts = parseUserscriptList({ status: "ok", scripts: raw?.scripts }) ?? [];
  const overrides = Object.fromEntries(
    Object.entries((raw?.overrides ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    ),
  );
  return { scripts, overrides };
}

export function saveLibrary(library: UserscriptLibrary): void {
  void writeStoredJson(INDEX_FILE, library);
}

export function loadGmValues(): GmValues {
  const raw = readStoredJson(VALUES_FILE);
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as GmValues) : {};
}

export function saveGmValues(values: GmValues): void {
  void writeStoredJson(VALUES_FILE, values);
}

/** 页面 GM_setValue / GM_deleteValue 回传后的新存值；消息不带 value 即删除。 */
export function withGmValue(
  values: GmValues,
  change: { readonly scriptId: string; readonly key: string; readonly value?: unknown },
): GmValues {
  const own: Record<string, unknown> = { ...values[change.scriptId] };
  if ("value" in change) own[change.key] = change.value;
  else delete own[change.key];
  return { ...values, [change.scriptId]: own };
}

/** 只读已启用脚本的源码；缓存缺失的脚本先跳过，等下次同步。 */
export function loadSources(library: UserscriptLibrary): Readonly<Record<string, string>> {
  return Object.fromEntries(
    library.scripts.flatMap((meta) => {
      if (!isEnabled(library, meta)) return [];
      const source = readStoredText(sourceFile(meta));
      return source === null ? [] : [[meta.id, source] as const];
    }),
  );
}

export function injectableScripts(
  library: UserscriptLibrary,
  sources: Readonly<Record<string, string>>,
  values: GmValues,
): InjectableScript[] {
  return library.scripts.flatMap((meta) => {
    const source = sources[meta.id];
    return source === undefined || !isEnabled(library, meta)
      ? []
      : [{ meta, source, values: values[meta.id] ?? {} }];
  });
}

export type SyncResult =
  | {
      readonly ok: true;
      readonly library: UserscriptLibrary;
      readonly failed: number;
      readonly changes: ReadonlyArray<ScriptChange>;
    }
  | { readonly ok: false; readonly message: string };

export async function syncLibrary(
  environmentId: EnvironmentId | null,
  current: UserscriptLibrary,
): Promise<SyncResult> {
  const listed = await hubRequest(environmentId, "/browser/userscripts");
  if (listed === null || listed.status === 401 || listed.status >= 500) {
    return {
      ok: false,
      message: msg("Can’t reach the computer. Using scripts cached on this phone."),
    };
  }
  if (listed.status === 404) {
    return {
      ok: false,
      message: msg(
        "This version of T3 on your computer doesn’t support the script library. Update it and sync again.",
      ),
    };
  }
  const scripts = parseUserscriptList(parseJson(listed.text));
  if (scripts === null) {
    return {
      ok: false,
      message: msg(
        "The computer returned an invalid script list. Using scripts cached on this phone.",
      ),
    };
  }
  const cached = new Map(current.scripts.map((meta) => [meta.id, meta]));
  let failed = 0;
  const kept: UserscriptMeta[] = [];
  for (const meta of scripts) {
    const previous = cached.get(meta.id);
    const fresh =
      previous?.sha256 === meta.sha256 &&
      previous.fileName === meta.fileName &&
      readStoredText(sourceFile(meta)) !== null;
    if (fresh) {
      kept.push(meta);
      continue;
    }
    const response = await hubRequest(
      environmentId,
      `/browser/userscripts/${encodeURIComponent(meta.fileName)}`,
      { timeoutMs: 60_000 },
    );
    const digest =
      response?.status === 200
        ? await digestStringAsync(CryptoDigestAlgorithm.SHA256, response.text)
        : null;
    if (response === null || digest !== meta.sha256) {
      failed += 1;
      if (previous !== undefined && readStoredText(sourceFile(previous)) !== null)
        kept.push(previous);
      continue;
    }
    await writeStoredText(sourceFile(meta), response.text);
    kept.push(meta);
  }
  const keptFiles = new Set(kept.map((meta) => meta.fileName));
  for (const meta of current.scripts) {
    if (!keptFiles.has(meta.fileName)) deleteStored(sourceFile(meta));
  }
  const ids = new Set(kept.map((meta) => meta.id));
  const overrides = Object.fromEntries(
    Object.entries(current.overrides).filter(([id]) => ids.has(id)),
  );
  return {
    ok: true,
    library: { scripts: kept, overrides },
    failed,
    changes: diffLibrary(current.scripts, kept),
  };
}
