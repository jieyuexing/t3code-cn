import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Speech from "expo-speech";
import { Platform } from "react-native";

import { hubRequest } from "./browserHub.cn";
import { createDubBridge } from "./dubBridge.cn";
import { createDubSpeech, speakLanguage } from "./dubSpeech.cn";
import type { PageMessage } from "./pageScripts.cn";
import { BRIDGE_SENTINEL, xhrAllowed, type UserscriptMeta } from "./userscripts.cn";

export interface XhrReply {
  readonly status: number;
  readonly statusText?: string;
  readonly responseText?: string;
  readonly responseHeaders?: string;
  readonly finalUrl?: string;
  readonly error?: "blocked" | "network" | "timeout";
}

const XHR_TIMEOUT_MS = 30_000;
const json = (status: number, body: unknown): XhrReply => ({
  status,
  responseText: JSON.stringify(body),
  responseHeaders: "content-type: application/json\r\n",
});

const dubBridge = createDubBridge({
  hub: hubRequest,
  speech: createDubSpeech(Speech, { language: speakLanguage(Platform.OS) }),
});

/** 切页、重新加载时调用：取消该 WebView 名下在途的配音请求并停掉朗读，不改可见状态，不碰别的 WebView。 */
export const stopDubScope = dubBridge.cancelScope;
/** WebView 可见性：必须在可见时传 true；不可见/销毁传 false，立即取消在途配音并拒绝新的合成与朗读（默认不可见）。 */
export const setDubScopeVisible = dubBridge.setScopeVisible;
export const abortGmXhr = dubBridge.abort;

/** 桥地址只认翻译与配音：翻译转发到电脑 /api/cn/browser/translate，生词本等其他桥接口手机上不提供。 */
async function bridgeRequest(input: {
  readonly environmentId: EnvironmentId | null;
  readonly path: string;
  readonly method: string;
  readonly data: string | undefined;
  readonly scope: string;
  readonly requestId: string;
  readonly timeoutMs: number | undefined;
  readonly meta: UserscriptMeta | undefined;
  readonly pageUrl: string;
}): Promise<XhrReply> {
  const { environmentId, method, data } = input;
  const path = input.path.split("?")[0] ?? "";
  if (method === "POST" && path.startsWith("/v1/dub")) {
    const dub = await dubBridge.handle({
      environmentId,
      scope: input.scope,
      requestId: input.requestId,
      scriptId: input.meta?.id,
      pageUrl: input.pageUrl,
      path,
      data,
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    });
    return json(dub.status, dub.body);
  }
  if (method !== "POST" || path !== "/v1/translate") {
    return json(404, { status: "error", error_code: "unsupported_on_mobile" });
  }
  let body: unknown;
  try {
    body = JSON.parse(data ?? "");
  } catch {
    return json(400, { status: "error", error_code: "translate_invalid_input" });
  }
  const response = await hubRequest(environmentId, "/browser/translate", {
    method: "POST",
    body,
    timeoutMs: 45_000,
  });
  if (response === null) {
    return json(503, { status: "error", error_code: "hub_unreachable" });
  }
  return {
    status: response.status,
    responseText: response.text,
    responseHeaders: "content-type: application/json\r\n",
  };
}

/**
 * 替页面脚本发 GM_xmlhttpRequest。普通请求不带任何 App 凭据（credentials: omit）；
 * 只有发往桥地址的翻译与配音才经电脑或本机朗读处理。
 */
export async function runGmXhr(input: {
  readonly message: Extract<PageMessage, { type: "gm-xhr" }>;
  readonly meta: UserscriptMeta | undefined;
  readonly pageUrl: string;
  readonly expectedToken: string;
  readonly environmentId: EnvironmentId | null;
  /** 当前 WebView 实例标识，朗读按它归属，切页/销毁时按它清理。 */
  readonly scope: string;
}): Promise<XhrReply> {
  const { details } = input.message;
  const url = typeof details.url === "string" ? details.url : "";
  const method = typeof details.method === "string" ? details.method.toUpperCase() : "GET";
  const data = typeof details.data === "string" ? details.data : undefined;
  if (
    !xhrAllowed({
      meta: input.meta,
      pageUrl: input.pageUrl,
      requestUrl: url,
      token: input.message.token,
      expectedToken: input.expectedToken,
    })
  ) {
    return { status: 0, error: "blocked" };
  }
  if (url.startsWith(`${BRIDGE_SENTINEL}/`)) {
    return bridgeRequest({
      environmentId: input.environmentId,
      path: url.slice(BRIDGE_SENTINEL.length),
      method,
      data,
      scope: input.scope,
      requestId: input.message.requestId,
      timeoutMs: typeof details.timeout === "number" ? details.timeout : undefined,
      meta: input.meta,
      pageUrl: input.pageUrl,
    });
  }
  const headers =
    typeof details.headers === "object" && details.headers !== null
      ? Object.fromEntries(
          Object.entries(details.headers).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {};
  const controller = new AbortController();
  const timeout =
    typeof details.timeout === "number" && details.timeout > 0 ? details.timeout : XHR_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), Math.min(timeout, XHR_TIMEOUT_MS));
  try {
    const response = await fetch(url, {
      method,
      headers,
      credentials: "omit",
      signal: controller.signal,
      ...(data === undefined || method === "GET" || method === "HEAD" ? {} : { body: data }),
    });
    const responseHeaders = [...response.headers.entries()]
      .map(([name, value]) => `${name}: ${value}\r\n`)
      .join("");
    return {
      status: response.status,
      statusText: response.statusText,
      responseText: await response.text(),
      responseHeaders,
      finalUrl: response.url || url,
    };
  } catch {
    return { status: 0, error: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

export const gmXhrReplyScript = (requestId: string, reply: XhrReply) =>
  `window.__t3cnGm&&window.__t3cnGm.xhr(${JSON.stringify(requestId)},${JSON.stringify(reply)});true;`;

export const gmMenuScript = (scriptId: string, commandId: string) =>
  `window.__t3cnGm&&window.__t3cnGm.menu(${JSON.stringify(scriptId)},${JSON.stringify(commandId)});true;`;

export const gmNotifyScript = (notifyId: string, event: "click" | "done") =>
  `window.__t3cnGm&&window.__t3cnGm.notify(${JSON.stringify(notifyId)},${JSON.stringify(event)});true;`;

export const gmDownloadReplyScript = (requestId: string, error?: string) =>
  `window.__t3cnGm&&window.__t3cnGm.download(${JSON.stringify(requestId)},${JSON.stringify(error === undefined ? {} : { error })});true;`;
