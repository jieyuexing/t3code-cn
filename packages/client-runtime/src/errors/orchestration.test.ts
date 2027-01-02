import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2DispatchCommandError,
  OrchestrationV2ThreadLaunchError,
} from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { wasLaunchThreadIdTaken } from "./orchestration.ts";
import { errorDisplayMessage, thrownErrorMessage, withI18nMessage } from "./translatable.ts";

const launchError = (fields: { readonly threadIdTaken?: true } = {}) =>
  new OrchestrationV2ThreadLaunchError({
    commandId: CommandId.make("command-1"),
    projectId: ProjectId.make("project-1"),
    message: "Failed to launch thread",
    ...fields,
  });

describe("wasLaunchThreadIdTaken", () => {
  it("recognizes a launch refused because its thread id is taken, after a wire round trip", () => {
    const codec = Schema.toCodecJson(OrchestrationV2ThreadLaunchError);
    const decode = (error: OrchestrationV2ThreadLaunchError) =>
      Schema.decodeSync(codec)(Schema.encodeSync(codec)(error));

    expect(wasLaunchThreadIdTaken(decode(launchError({ threadIdTaken: true })))).toBe(true);
    expect(wasLaunchThreadIdTaken(decode(launchError()))).toBe(false);
    expect(wasLaunchThreadIdTaken(new Error("Failed to launch thread"))).toBe(false);
  });
});

const mountRefusals = [
  ["thread.tag.set", "Return the thread from its captain before creating a manual association."],
  [
    "thread.captain.assign",
    "This thread is manually mounted under another thread. Remove that manual association before handing it over to a captain.",
  ],
  [
    "thread.captain.assign",
    "This thread has manually mounted sessions under it. Remove those manual associations before handing it over to a captain.",
  ],
  [
    "thread.captain.assign",
    "Cannot hand a protected company thread over to a captain outside that scope.",
  ],
] as const;

const dispatchError = (commandType: string, message: string) =>
  new OrchestrationV2DispatchCommandError({
    commandId: CommandId.make("command-1"),
    commandType,
    message,
    detail: message,
  });

describe("displaying manual mount and captain assignment refusals", () => {
  it.each(mountRefusals)("localizes the exact %s refusal: %s", (commandType, message) => {
    const codec = Schema.toCodecJson(OrchestrationV2DispatchCommandError);
    const error = Schema.decodeSync(codec)(
      Schema.encodeSync(codec)(dispatchError(commandType, message)),
    );
    const resolve = ((sentence) => (sentence === message ? "已翻译的拒绝原因" : "其他文案")) as M;

    expect(errorDisplayMessage(error, resolve)).toBe("已翻译的拒绝原因");
    expect(thrownErrorMessage(error, resolve)).toBe("已翻译的拒绝原因");
    expect(errorDisplayMessage(error)).toBe(message);
    expect(thrownErrorMessage(error)).toBe(message);
    expect(error.message).toBe(message);
  });

  it("preserves other errors, command scopes, and explicitly marked messages", () => {
    const [commandType, message] = mountRefusals[0];
    const resolve = (() => "已翻译") as M;
    const unrelated = [
      dispatchError(commandType, "A different refusal."),
      dispatchError(commandType, `${message} Extra detail.`),
      dispatchError("thread.captain.assign", message),
      new Error(message),
    ];
    for (const error of unrelated) {
      expect(errorDisplayMessage(error, resolve)).toBe(error.message);
      expect(thrownErrorMessage(error, resolve)).toBe(error.message);
    }

    const marked = withI18nMessage(dispatchError(commandType, message), msg("Already marked."));
    expect(errorDisplayMessage(marked)).toBe("Already marked.");
    expect(thrownErrorMessage(marked)).toBe("Already marked.");
  });
});
