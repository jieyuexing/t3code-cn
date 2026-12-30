import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as HandoffNestedRepositories from "../peer/handoff/HandoffNestedRepositories.cn.ts";
import { threadWorkspaceRoot } from "../project/threadWorkspaceRoot.ts";

const NO_STORE = { "cache-control": "no-store" };
const query = Schema.Struct({ threadId: ThreadId });

const refuse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

export const handoffNestedRepositoriesRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const repositories = yield* HandoffNestedRepositories.HandoffNestedRepositories;
    const get = Effect.fn("HandoffNestedRepositoriesHttp.get")(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      const input = yield* HttpServerRequest.schemaSearchParams(query).pipe(Effect.option);
      if (input._tag === "None") return refuse(400, "Invalid thread id.");
      const cwd = yield* threadWorkspaceRoot(input.value.threadId);
      if (cwd === undefined) return refuse(404, "Thread workspace not found.");
      const result = yield* repositories.scan(cwd);
      if (result === null) return refuse(503, "Could not check nested repositories.");
      return HttpServerResponse.jsonUnsafe({ repositories: result }, { headers: NO_STORE });
    });
    return HttpRouter.add(
      "GET",
      "/api/cn/thread-handoff/nested-repositories",
      get().pipe(Effect.interruptible),
    );
  }),
).pipe(Layer.provide(HandoffNestedRepositories.layer));
