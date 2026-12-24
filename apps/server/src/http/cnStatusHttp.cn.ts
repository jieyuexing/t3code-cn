import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import { dispatchBalancerStatusCn } from "../mcp/dispatchBalancer.cn.ts";
import { multiDeviceStatusCn } from "../mcp/environmentBalancer.cn.ts";

/** Read-only state of fork behaviors that come from generated files, for the Assistant settings page. */
export const CN_STATUS_PATH = "/api/cn/status";

const NO_STORE = { "cache-control": "no-store" };

export const cnStatusRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const handleGet = Effect.fn("CnStatusHttp.get")(function* () {
      yield* authenticateMediaRequest(AuthDiagnosticsReadScope);
      const dispatch = yield* dispatchBalancerStatusCn(stateDir);
      return HttpServerResponse.jsonUnsafe(
        { version: 1, dispatch: { ...dispatch, multiDevice: multiDeviceStatusCn(stateDir) } },
        { headers: NO_STORE },
      );
    });

    return HttpRouter.add("GET", CN_STATUS_PATH, handleGet());
  }),
);
