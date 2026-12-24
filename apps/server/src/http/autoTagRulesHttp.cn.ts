import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import {
  AUTO_TAGS_FILE,
  extractTitleTagRules,
  makeAutoTagsLoader,
  type AutoTagsDocument,
} from "../orchestration-v2/autoTagReactor.cn.ts";

export const AUTO_TAG_RULES_PATH = "/api/cn/auto-tag-rules";

const NO_STORE = { "cache-control": "no-store" };

interface AutoTagRulesRouteOptions {
  readonly loadDocument?: () => AutoTagsDocument;
}

const handleGet = (loadDocument: () => AutoTagsDocument) =>
  Effect.fn("AutoTagRulesHttp.get")(function* () {
    yield* authenticateMediaRequest(AuthOrchestrationReadScope);
    return HttpServerResponse.jsonUnsafe(extractTitleTagRules(loadDocument()), {
      headers: NO_STORE,
    });
  });

const makeAutoTagRulesRouteLayer = (options?: AutoTagRulesRouteOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      if (options?.loadDocument !== undefined) {
        return HttpRouter.add("GET", AUTO_TAG_RULES_PATH, handleGet(options.loadDocument)());
      }
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const loadDocument = makeAutoTagsLoader(path.join(stateDir, AUTO_TAGS_FILE));
      return HttpRouter.add("GET", AUTO_TAG_RULES_PATH, handleGet(loadDocument)());
    }),
  );

export const autoTagRulesRouteLayer = makeAutoTagRulesRouteLayer();
