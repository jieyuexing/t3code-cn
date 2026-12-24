import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";
import {
  listRemoteDirectory,
  type ListRemoteDirectoryInput,
  type ListRemoteDirectoryOptions,
} from "../cn/ssh/sshList.cn.ts";

export const CN_SSH_LIST_PATH = "/api/cn/ssh/list";
export const MAX_SSH_LIST_BODY_BYTES = 8 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const appendNoStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(HttpServerResponse.setHeader(response, "cache-control", "no-store")),
);

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const parseRequestBody = (raw: unknown): ListRemoteDirectoryInput | string => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return "请求体必须是 JSON 对象。";
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "alias" && key !== "path") {
      return "只接受 alias 和可选的 path 字段。";
    }
  }
  if (typeof record.alias !== "string") {
    return "alias 必须是字符串。";
  }
  if (record.path !== undefined && typeof record.path !== "string") {
    return "path 必须是字符串。";
  }
  return record.path === undefined
    ? { alias: record.alias }
    : { alias: record.alias, path: record.path };
};

export type CnSshRouteOptions = ListRemoteDirectoryOptions;

export const makeCnSshRouteLayer = (options: CnSshRouteOptions = {}) => {
  const handleList = Effect.fn("CnSshHttp.list")(function* () {
    yield* appendNoStore;
    yield* authenticateMediaRequest(AuthTerminalOperateScope);

    const request = yield* HttpServerRequest.HttpServerRequest;
    const raw = yield* request.json.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(MAX_SSH_LIST_BODY_BYTES),
      ),
      Effect.option,
    );
    if (Option.isNone(raw)) {
      return jsonResponse(400, { error: "请求体不是合法 JSON 或超出大小限制。" });
    }

    const input = parseRequestBody(raw.value);
    if (typeof input === "string") {
      return jsonResponse(400, { error: input });
    }

    const outcome = yield* Effect.result(listRemoteDirectory(input, options));
    if (outcome._tag === "Failure") {
      return jsonResponse(outcome.failure.status, { error: outcome.failure.message });
    }

    return jsonResponse(200, {
      path: outcome.success.path,
      entries: outcome.success.entries,
      truncated: outcome.success.truncated,
    });
  });

  return HttpRouter.add("POST", CN_SSH_LIST_PATH, Effect.interruptible(handleList()));
};

export const cnSshRouteLayer = makeCnSshRouteLayer();
