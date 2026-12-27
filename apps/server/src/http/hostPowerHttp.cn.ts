import { AuthRelayConfigureScope } from "@t3tools/contracts/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ByteSize from "effect/ByteSize";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as ProcessRunner from "../processRunner.ts";
import { hostVpnRouteLayer } from "./hostVpnHttp.cn.ts";

// Human-only HTTP route; never exposed as an MCP tool because host power actions are one-way doors.
export const HOST_POWER_PATH = "/api/cn/host/power";
const DEFAULT_HOST_POWER_DELAY_MS = 5_000;

const MAX_BODY_BYTES = 4 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const HostPowerActionSchema = Schema.Literals(["restart", "shutdown"]);
export type HostPowerAction = typeof HostPowerActionSchema.Type;

const HostPowerRequest = Schema.Struct({
  action: HostPowerActionSchema,
});
const decodeRequest = Schema.decodeUnknownOption(HostPowerRequest);

export interface HostPowerCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export type HostPowerExecutor = (
  command: HostPowerCommand,
  action: HostPowerAction,
) => Effect.Effect<void, HostPowerCommandError | ProcessRunner.ProcessRunError>;

export interface HostPowerRouteOptions {
  readonly delayMs?: number | undefined;
  readonly execute?: HostPowerExecutor | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly dryRun?: boolean | undefined;
}

export class HostPowerCommandError extends Schema.TaggedError<
  HostPowerCommandError,
  { readonly brand: unique symbol }
>()("HostPowerCommandError", {
  command: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  stderr: Schema.String,
}) {
  override get message(): string {
    return this.stderr.length > 0
      ? `Command '${this.command}' failed (${this.exitCode ?? "signal"}): ${this.stderr}`
      : `Command '${this.command}' failed (${this.exitCode ?? "signal"}).`;
  }
}

export function resolveHostPowerCommand(
  platform: NodeJS.Platform,
  action: HostPowerAction,
): HostPowerCommand | null {
  switch (platform) {
    case "win32":
      return {
        command: "shutdown",
        args: [action === "restart" ? "/r" : "/s", "/t", "0"],
      };
    case "darwin":
      // System Events avoids sudo and lets GUI apps prompt for unsaved documents before quitting.
      return {
        command: "osascript",
        args: [
          "-e",
          action === "restart"
            ? 'tell application "System Events" to restart'
            : 'tell application "System Events" to shut down',
        ],
      };
    case "linux":
      return {
        command: "systemctl",
        args: [action === "restart" ? "reboot" : "poweroff"],
      };
    default:
      return null;
  }
}

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const refusal = (status: number, error: string, extra?: Record<string, unknown>) =>
  jsonResponse(status, { error, ...extra });

const readBody = Effect.fn("HostPowerHttp.readBody")(function* (limit: number) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > limit) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit)),
    Effect.option,
  );
});

const handleWithExecutor = <R>(
  executor: (
    command: HostPowerCommand,
    action: HostPowerAction,
  ) => Effect.Effect<void, HostPowerCommandError | ProcessRunner.ProcessRunError, R>,
  options?: Omit<HostPowerRouteOptions, "execute">,
) =>
  Effect.fn("HostPowerHttp.handle")(function* () {
    yield* authenticateMediaRequest(AuthRelayConfigureScope);

    const parsed = Option.flatMap(yield* readBody(MAX_BODY_BYTES), decodeRequest);
    if (Option.isNone(parsed)) {
      return refusal(400, "The request body is not valid.");
    }

    const platform = options?.platform ?? (yield* HostProcess.Platform);
    const { action } = parsed.value;
    const commandSpec = resolveHostPowerCommand(platform, action);
    if (commandSpec === null) {
      return refusal(501, "Host power controls are not supported on this platform.", {
        code: "unsupported_platform",
      });
    }

    const env = yield* HostProcess.Environment;
    const dryRun = options?.dryRun ?? env.T3CODE_CN_HOST_POWER_DRY_RUN === "1";
    const delayMs = Math.max(0, options?.delayMs ?? DEFAULT_HOST_POWER_DELAY_MS);

    const runAction = dryRun
      ? Effect.logInfo("Host power command skipped in dry-run mode", {
          action,
          platform,
          command: commandSpec.command,
          args: commandSpec.args,
        })
      : executor(commandSpec, action);

    yield* Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.andThen(runAction),
      Effect.catchCause((cause) =>
        Effect.logError("Host power command failed", {
          action,
          platform,
          command: commandSpec.command,
          args: commandSpec.args,
          cause,
        }),
      ),
      Effect.forkDetach,
    );

    return jsonResponse(202, {
      ok: true,
      action,
      delayMs,
      ...(dryRun ? { dryRun: true } : {}),
    });
  });

const runHostPowerCommand = Effect.fn("HostPowerHttp.runHostPowerCommand")(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
  commandSpec: HostPowerCommand,
): Effect.fn.Return<void, HostPowerCommandError | ProcessRunner.ProcessRunError> {
  const result = yield* runner.run({
    command: commandSpec.command,
    args: commandSpec.args,
    timeout: "30 seconds",
  });
  if (result.code !== 0) {
    return yield* new HostPowerCommandError({
      command: commandSpec.command,
      exitCode: result.code,
      stderr: result.stderr.trim(),
    });
  }
});

export const makeHostPowerRouteLayer = (options?: HostPowerRouteOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const customExecutor = options?.execute;
      if (customExecutor !== undefined) {
        return HttpRouter.add(
          "POST",
          HOST_POWER_PATH,
          Effect.interruptible(handleWithExecutor(customExecutor, options)()),
        );
      }
      const runner = yield* ProcessRunner.ProcessRunner;
      return HttpRouter.add(
        "POST",
        HOST_POWER_PATH,
        Effect.interruptible(
          handleWithExecutor((commandSpec) => runHostPowerCommand(runner, commandSpec), options)(),
        ),
      );
    }),
  ).pipe(Layer.provide(ProcessRunner.layer));

// The VPN switch mounts here with the other host controls.
export const hostPowerRouteLayer = Layer.merge(makeHostPowerRouteLayer(), hostVpnRouteLayer);
