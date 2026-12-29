// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- Local cache persistence, warm-node probe, and SSRF-safe image OCR helper run directly outside an Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const DEFAULT_MAX_TEXT_ENTRIES = 2_500;
const DEFAULT_MAX_IMAGE_ENTRIES = 200;
const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
const FLUSH_DEBOUNCE_MS = 1_500;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 10_000;
const MAX_IMAGE_REDIRECTS = 3;
const OCR_TIMEOUT_MS = 25_000;
const PROBE_TTL_MS = 8_000;
const WARM_HINT_TTL_MS = 4 * 60 * 1_000;

export const OCR_BASE_URL_ENV = "T3CODE_CN_OCR_BASE_URL";
const OCR_MODEL_ENV = "T3CODE_CN_OCR_MODEL";
const DEFAULT_OCR_BASE_URL = "https://desktop2037.taile43431.ts.net:8800/internal/local/v1";
const DEFAULT_OCR_MODEL = "glm-ocr";

export interface CachedTextEntry {
  readonly text: string;
  readonly detected?: string;
  readonly provider: string;
  readonly savedAt: number;
}

export interface ImageParagraph {
  readonly original: string;
  readonly translation: string;
}

export interface CachedImageEntry {
  readonly paragraphs: ReadonlyArray<ImageParagraph>;
  readonly ocrModel: string;
  readonly provider: string;
  readonly savedAt: number;
}

interface PersistedCacheFile {
  readonly schema_version: 1;
  readonly text: Record<string, CachedTextEntry>;
  readonly image: Record<string, CachedImageEntry>;
}

const sha256Hex = (input: string) => NodeCrypto.createHash("sha256").update(input).digest("hex");

export class BrowserTranslateCache {
  private readonly filePath: string | null;
  private readonly ttlMs: number;
  private readonly maxTextEntries: number;
  private readonly maxImageEntries: number;
  private readonly textMap = new Map<string, CachedTextEntry>();
  private readonly imageMap = new Map<string, CachedImageEntry>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private loaded = false;

  constructor(options?: {
    readonly filePath?: string | null;
    readonly ttlMs?: number;
    readonly maxTextEntries?: number;
    readonly maxImageEntries?: number;
  }) {
    this.filePath = options?.filePath ?? null;
    this.ttlMs = options?.ttlMs ?? DEFAULT_CACHE_TTL_MS;
    this.maxTextEntries = options?.maxTextEntries ?? DEFAULT_MAX_TEXT_ENTRIES;
    this.maxImageEntries = options?.maxImageEntries ?? DEFAULT_MAX_IMAGE_ENTRIES;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.filePath) return;
    try {
      const raw = NodeFS.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedCacheFile>;
      if (parsed?.schema_version !== 1) return;
      const now = Date.now();
      for (const [k, v] of Object.entries(parsed.text ?? {})) {
        if (
          v &&
          typeof v.text === "string" &&
          typeof v.savedAt === "number" &&
          now - v.savedAt < this.ttlMs
        ) {
          this.textMap.set(k, v);
        }
      }
      for (const [k, v] of Object.entries(parsed.image ?? {})) {
        if (
          v &&
          Array.isArray(v.paragraphs) &&
          typeof v.savedAt === "number" &&
          now - v.savedAt < this.ttlMs
        ) {
          this.imageMap.set(k, v);
        }
      }
    } catch {
      // Missing or corrupted cache file starts clean.
    }
  }

  private scheduleFlush(): void {
    if (!this.filePath || this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, FLUSH_DEBOUNCE_MS);
    this.flushTimer.unref?.();
  }

  public flushNow(): void {
    if (!this.filePath) return;
    try {
      NodeFS.mkdirSync(NodePath.dirname(this.filePath), { recursive: true });
      const payload: PersistedCacheFile = {
        schema_version: 1,
        text: Object.fromEntries(this.textMap.entries()),
        image: Object.fromEntries(this.imageMap.entries()),
      };
      const tmp = `${this.filePath}.tmp`;
      NodeFS.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
      NodeFS.renameSync(tmp, this.filePath);
    } catch {
      // Cache persistence is best-effort; never fail a live translation.
    }
  }

  public textKey(to: string, sourceText: string): string {
    return sha256Hex(`text|${to}|${sourceText}`);
  }

  public imageKey(to: string, imageIdentity: string): string {
    return sha256Hex(`img|${to}|${imageIdentity}`);
  }

  public getText(to: string, sourceText: string): CachedTextEntry | null {
    this.ensureLoaded();
    const key = this.textKey(to, sourceText);
    const entry = this.textMap.get(key);
    if (!entry) return null;
    if (Date.now() - entry.savedAt >= this.ttlMs) {
      this.textMap.delete(key);
      return null;
    }
    // LRU touch
    this.textMap.delete(key);
    this.textMap.set(key, entry);
    return entry;
  }

  public setText(to: string, sourceText: string, value: Omit<CachedTextEntry, "savedAt">): void {
    this.ensureLoaded();
    const key = this.textKey(to, sourceText);
    this.textMap.delete(key);
    while (this.textMap.size >= this.maxTextEntries) {
      const oldest = this.textMap.keys().next().value;
      if (oldest === undefined) break;
      this.textMap.delete(oldest);
    }
    this.textMap.set(key, { ...value, savedAt: Date.now() });
    this.scheduleFlush();
  }

  public getImage(to: string, imageIdentity: string): CachedImageEntry | null {
    this.ensureLoaded();
    const key = this.imageKey(to, imageIdentity);
    const entry = this.imageMap.get(key);
    if (!entry) return null;
    if (Date.now() - entry.savedAt >= this.ttlMs) {
      this.imageMap.delete(key);
      return null;
    }
    this.imageMap.delete(key);
    this.imageMap.set(key, entry);
    return entry;
  }

  public setImage(
    to: string,
    imageIdentity: string,
    value: Omit<CachedImageEntry, "savedAt">,
  ): void {
    this.ensureLoaded();
    const key = this.imageKey(to, imageIdentity);
    this.imageMap.delete(key);
    while (this.imageMap.size >= this.maxImageEntries) {
      const oldest = this.imageMap.keys().next().value;
      if (oldest === undefined) break;
      this.imageMap.delete(oldest);
    }
    this.imageMap.set(key, { ...value, savedAt: Date.now() });
    this.scheduleFlush();
  }
}

interface ProbeSnapshot {
  readonly warm: boolean;
  readonly checkedAt: number;
}

/**
 * 热态优先本地负载均衡：
 * - 本地节点（如 desktop_translate / lms_gemma）之间优先路由到已经热态的节点，避免无谓冷启动；
 * - 两边都冷时维持配置的 primary 顺序（优先唤醒台式机省 Mac 内存）；
 * - 带短 TTL 探测缓存与成功热态记忆，不给每次翻译增加多余网络 RTT。
 */
export class WarmProviderBalancer {
  private readonly probeCache = new Map<string, ProbeSnapshot>();
  private readonly warmHints = new Map<string, number>();
  private readonly now: () => number;

  constructor(options?: { readonly now?: () => number }) {
    this.now = options?.now ?? (() => Date.now());
  }

  public noteSuccess(provider: string): void {
    this.warmHints.set(provider, this.now());
  }

  public noteFailure(provider: string): void {
    this.warmHints.delete(provider);
    this.probeCache.set(provider, { warm: false, checkedAt: this.now() });
  }

  private async probeLocalNodeDirect(provider: string): Promise<boolean | null> {
    const now = this.now();
    const cached = this.probeCache.get(provider);
    if (cached && now - cached.checkedAt < PROBE_TTL_MS) {
      return cached.warm;
    }

    if (provider === "lms_gemma") {
      const warm = await probeHttpOk("http://127.0.0.1:1234/v1/models", 350);
      this.probeCache.set(provider, { warm, checkedAt: now });
      return warm;
    }
    if (provider === "desktop_translate") {
      const warm = await probeDesktopTranslateWarm(600);
      this.probeCache.set(provider, { warm, checkedAt: now });
      return warm;
    }
    return null;
  }

  private async isLocalNodeWarm(provider: string): Promise<boolean | null> {
    const now = this.now();
    const hint = this.warmHints.get(provider);
    if (hint !== undefined && now - hint < WARM_HINT_TTL_MS) {
      return true;
    }
    return this.probeLocalNodeDirect(provider);
  }

  private isLocalPair(primary: string, fallback: string): boolean {
    return (
      (primary === "desktop_translate" && fallback === "lms_gemma") ||
      (primary === "lms_gemma" && fallback === "desktop_translate")
    );
  }

  public async chooseOrder(
    primary: string,
    fallback: string | null,
  ): Promise<ReadonlyArray<string>> {
    if (!fallback || fallback === primary) return [primary];
    if (!this.isLocalPair(primary, fallback)) return [primary, fallback];

    const [primaryWarm, fallbackWarm] = await Promise.all([
      this.isLocalNodeWarm(primary),
      this.isLocalNodeWarm(fallback),
    ]);
    // 只有当 primary 冷着、而 fallback 已经热在显存里时，才优先借用热态 fallback 免冷启
    if (primaryWarm === false && fallbackWarm === true) {
      return [fallback, primary];
    }
    return [primary, fallback];
  }

  // 字幕路由必须直接探测，不能读 warmHints（haken translate 断连时 rc=0 会误记成功）。
  public async chooseSubtitleOrder(
    primary: string,
    fallback: string | null,
    onBattery: boolean,
  ): Promise<ReadonlyArray<string>> {
    if (!fallback || fallback === primary) return [primary];
    if (!this.isLocalPair(primary, fallback)) return [primary, fallback];

    if (!onBattery) {
      if ((await this.probeLocalNodeDirect("lms_gemma")) === true) {
        return ["lms_gemma", "desktop_translate"];
      }
      if ((await this.probeLocalNodeDirect("desktop_translate")) === true) {
        return ["desktop_translate", "lms_gemma"];
      }
      return [primary, fallback];
    }

    if ((await this.probeLocalNodeDirect("desktop_translate")) === true) {
      return ["desktop_translate", "lms_gemma"];
    }
    if ((await this.probeLocalNodeDirect("lms_gemma")) === true) {
      return ["lms_gemma", "desktop_translate"];
    }
    return [primary, fallback];
  }
}

async function probeHttpOk(url: string, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "GET", signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function probeDesktopTranslateWarm(timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(
      "https://desktop2037.taile43431.ts.net:8800/api/translate/models/health",
      {
        method: "GET",
        signal: controller.signal,
      },
    );
    if (!res.ok) return false;
    const data = (await res.json()) as {
      readonly results?: ReadonlyArray<{ readonly available?: boolean }>;
    };
    return Boolean(data.results?.some((item) => item.available === true));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const PRIVATE_HOST_RE =
  /^(?:localhost|.*\.local|.*\.internal|.*\.ts\.net|0\.\d+\.\d+\.\d+|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[(?:::1?|::ffff:.*|fe[89ab][0-9a-f]:.*|f[cd][0-9a-f]{2}:.*)\])$/i;

export function isAllowedPublicImageUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.replace(/\.$/, "");
  if (!host || PRIVATE_HOST_RE.test(host)) return false;
  return true;
}

export function splitOcrParagraphs(rawText: string): ReadonlyArray<string> {
  const normalized = String(rawText || "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!normalized) return [];

  const blocks = normalized
    .split(/\n{2,}/)
    .map((block) =>
      block
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((block) => {
      if (block.length < 3) return false;
      // 跳过纯时间/纯数字状态栏噪声（如 "12:24", "4G 45", "12:24 PM"）
      if (/^(?:[\d:\s.,/%+-]+|AM|PM|4G|5G|Wi-?Fi)+$/i.test(block)) return false;
      return /[A-Za-z\u4e00-\u9fff\u3040-\u30ff]/.test(block);
    });

  return blocks.slice(0, 40);
}

const defaultImageFetchMessages = {
  publicHttpsOnly: () => "仅支持公开 HTTPS 图片地址",
  redirectMissing: () => "图片重定向缺少目标地址",
  redirectInvalid: () => "图片重定向目标地址无效",
  redirectNotAllowed: () => "图片重定向目标不在公开 HTTPS 允许范围内",
  tooManyRedirects: () => "图片重定向次数过多",
  fetchHttpError: (status: number) => `图片拉取失败（HTTP ${status}）`,
  notImage: () => "目标链接不是图片内容",
  invalidSize: () => "图片为空或超过 6 MB 上限",
  timeout: () => "拉取图片超时",
  fetchFailed: (detail: string) => `拉取图片失败：${detail}`,
};

export async function fetchPublicImageAsDataUrl(
  imageUrl: string,
  messages = defaultImageFetchMessages,
): Promise<
  { readonly ok: true; readonly dataUrl: string } | { readonly ok: false; readonly message: string }
> {
  if (!isAllowedPublicImageUrl(imageUrl)) {
    return { ok: false, message: messages.publicHttpsOnly() };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
  try {
    // 手动跟随重定向：每一跳在发请求前先校验目标，内网地址不会收到请求。
    let currentUrl = imageUrl;
    let res: Response | undefined;
    for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
      res = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.status < 300 || res.status >= 400) break;
      const location = res.headers.get("location");
      await res.body?.cancel();
      if (!location) return { ok: false, message: messages.redirectMissing() };
      let next: string;
      try {
        next = new URL(location, currentUrl).toString();
      } catch {
        return { ok: false, message: messages.redirectInvalid() };
      }
      if (!isAllowedPublicImageUrl(next)) {
        return { ok: false, message: messages.redirectNotAllowed() };
      }
      currentUrl = next;
      res = undefined;
    }
    if (!res) return { ok: false, message: messages.tooManyRedirects() };
    if (!res.ok) {
      return { ok: false, message: messages.fetchHttpError(res.status) };
    }
    const contentType = (res.headers.get("content-type") || "image/jpeg").split(";")[0]!.trim();
    if (!contentType.startsWith("image/")) {
      return { ok: false, message: messages.notImage() };
    }
    // 边读边计数，超过上限立即中止，避免整个响应体先占满内存。
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_IMAGE_BYTES) {
          await reader.cancel();
          return { ok: false, message: messages.invalidSize() };
        }
        chunks.push(value);
      }
    }
    if (total === 0) return { ok: false, message: messages.invalidSize() };
    const base64 = Buffer.concat(chunks).toString("base64");
    return { ok: true, dataUrl: `data:${contentType};base64,${base64}` };
  } catch (err) {
    return {
      ok: false,
      message: controller.signal.aborted
        ? messages.timeout()
        : messages.fetchFailed(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

const defaultOcrMessages = {
  httpError: (status: number) => `台式机 OCR 服务暂不可用（HTTP ${status}）`,
  httpErrorWithDetail: (status: number, detail: string) =>
    `台式机 OCR 服务暂不可用（HTTP ${status}）: ${detail}`,
  empty: () => "图片中未识别出有效文字",
  timeout: () => "台式机 OCR 识别超时",
  unreachable: (detail: string) => `连不上台式机 OCR 服务：${detail}`,
};

export async function runDesktopOcr(
  imageDataUrl: string,
  env: NodeJS.ProcessEnv = process.env,
  messages = defaultOcrMessages,
): Promise<
  | { readonly ok: true; readonly text: string; readonly model: string }
  | { readonly ok: false; readonly code: string; readonly message: string }
> {
  const baseUrl = (env[OCR_BASE_URL_ENV]?.trim() || DEFAULT_OCR_BASE_URL).replace(/\/+$/, "");
  const model = env[OCR_MODEL_ENV]?.trim() || DEFAULT_OCR_MODEL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 1024,
        messages: [
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: imageDataUrl } },
              { type: "text", text: "Text Recognition:" },
            ],
          },
        ],
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return {
        ok: false,
        code: res.status === 503 ? "ocr_busy" : "ocr_failed",
        message: detail
          ? messages.httpErrorWithDetail(res.status, detail.slice(0, 120))
          : messages.httpError(res.status),
      };
    }
    const json = (await res.json()) as {
      readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content?.trim() || "";
    if (!content) {
      return { ok: false, code: "ocr_empty", message: messages.empty() };
    }
    return { ok: true, text: content, model };
  } catch (err) {
    return {
      ok: false,
      code: controller.signal.aborted ? "ocr_timeout" : "ocr_unreachable",
      message: controller.signal.aborted
        ? messages.timeout()
        : messages.unreachable(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}
