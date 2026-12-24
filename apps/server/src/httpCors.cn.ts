import * as HttpServerResponse from "effect/http/HttpServerResponse";

// Must match PROMPT_ADVISOR_CONFIG_PATH and PROMPT_ADVISOR_ENABLED_PATH in http/promptRefinerHttp.cn.ts.
const PUT_PREFLIGHT_PATHS: ReadonlySet<string> = new Set([
  "/api/cn/prompt-advisor/config",
  "/api/cn/prompt-advisor/enabled",
]);

/**
 * The browser API CORS allows no PUT, so a renderer on another origin (the desktop app) could not
 * save the advisor settings. Only those two saves get PUT, and only on a preflight the CORS layer
 * already granted an origin and its methods, so a refused origin stays refused.
 */
export const withPutPreflight = (
  request: { readonly method: string; readonly url: string },
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const methods = response.headers["access-control-allow-methods"];
  if (
    request.method !== "OPTIONS" ||
    response.status !== 204 ||
    methods === undefined ||
    response.headers["access-control-allow-origin"] === undefined ||
    !PUT_PREFLIGHT_PATHS.has(request.url.split("?", 1)[0] ?? "")
  ) {
    return response;
  }
  return HttpServerResponse.setHeader(response, "access-control-allow-methods", `${methods}, PUT`);
};
