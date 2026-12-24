import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpEffect from "effect/http/HttpEffect";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as DockerStatus from "../device/DockerStatus.cn.ts";

const appendNoStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(HttpServerResponse.setHeader(response, "cache-control", "no-store")),
);

export const dockerStatusRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const docker = yield* DockerStatus.DockerStatusReader;
    return HttpRouter.add(
      "POST",
      "/api/cn/docker/ps",
      Effect.gen(function* () {
        yield* appendNoStore;
        yield* authenticateMediaRequest(AuthTerminalOperateScope);
        return HttpServerResponse.jsonUnsafe(yield* docker.list);
      }).pipe(Effect.interruptible),
    );
  }),
).pipe(Layer.provide(DockerStatus.layer));
