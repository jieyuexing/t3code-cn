import {
  AuthOrchestrationOperateScope,
  ProjectId,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  DEFAULT_TRANSLATE_TIMEOUT_MS,
  isTranslationTimeoutError,
  translatePanelText,
} from "../textGeneration/textTranslate.cn.ts";

export const TEXT_TRANSLATE_PATH = "/api/cn/translate";

const MAX_BODY_BYTES = 128 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const TranslateRequest = Schema.Struct({
  title: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.String,
  targetLang: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeRequest = Schema.decodeUnknownOption(TranslateRequest);

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

const readBody = Effect.fn("TextTranslateHttp.readBody")(function* (limit: number) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > limit) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit)),
    Effect.option,
  );
});

export interface TextTranslateRouteOptions {
  readonly timeoutMs?: number | undefined;
}

const handle = (options?: TextTranslateRouteOptions) =>
  Effect.fn("TextTranslateHttp.handle")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
    const parsed = Option.flatMap(yield* readBody(MAX_BODY_BYTES), decodeRequest);
    if (Option.isNone(parsed)) return refusal(400, "The request body is not valid.");

    const { title, body, targetLang } = parsed.value;
    const hasTitle = typeof title === "string" && title.trim().length > 0;
    const hasBody = body.trim().length > 0;
    if (!hasTitle && !hasBody) {
      return refusal(400, "The translation input must not be empty.");
    }

    const settingsService = yield* ServerSettings.ServerSettingsService;
    const settingsResult = yield* Effect.result(settingsService.getSettings);
    if (settingsResult._tag === "Failure") {
      return refusal(500, "Could not read server settings.");
    }

    const projectId = parsed.value.projectId?.trim() || null;
    const effectiveSettings =
      projectId === null
        ? settingsResult.success
        : resolveProjectSettings(settingsResult.success, ProjectId.make(projectId)).settings;
    const selection = effectiveSettings.textGenerationModelSelection;
    const generator = textGeneratorForSelection(effectiveSettings, selection.instanceId);
    const viaCli = generator === undefined || !generator.enabled;

    const outcome = yield* translatePanelText({
      title,
      body,
      targetLang,
      modelSelection: selection,
      timeoutMs: options?.timeoutMs ?? DEFAULT_TRANSLATE_TIMEOUT_MS,
    }).pipe(Effect.interruptible, Effect.result);

    if (outcome._tag === "Failure") {
      const status = isTranslationTimeoutError(outcome.failure) ? 504 : 502;
      return refusal(status, outcome.failure.detail);
    }

    return HttpServerResponse.jsonUnsafe(
      {
        ...outcome.success,
        viaCli,
      },
      { headers: NO_STORE },
    );
  });

export const makeTextTranslateRouteLayer = (options?: TextTranslateRouteOptions) =>
  HttpRouter.add("POST", TEXT_TRANSLATE_PATH, Effect.interruptible(handle(options)()));

export const textTranslateRouteLayer = makeTextTranslateRouteLayer();
