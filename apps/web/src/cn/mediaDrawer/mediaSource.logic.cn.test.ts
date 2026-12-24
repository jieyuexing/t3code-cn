import { expect, it } from "@effect/vitest";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { loadMediaThreads, selectMediaThreads } from "./mediaSource.logic.cn";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const projectId = ProjectId.make("project");
const first = ThreadId.make("first");
const second = ThreadId.make("second");
const now = DateTime.makeUnsafe("2026-12-24T02:00:00Z");
const later = DateTime.makeUnsafe("2026-12-24T03:00:00Z");
const access = { canReadPaths: true, homeDirectory: "/Users/tester" };

function project(environmentId = local) {
  return { environmentId, id: projectId, workspaceRoot: "/repo" };
}

function shell(id: ThreadId, environmentId = local, updatedAt = now) {
  return {
    id,
    environmentId,
    projectId,
    updatedAt: DateTime.formatIso(updatedAt),
    deletedAt: null,
  };
}

function thread(id: ThreadId, worktreePath: string | null = null) {
  return { id, projectId, title: `会话 ${id}`, worktreePath, deletedAt: null };
}

function message(
  threadId: ThreadId,
  text: string,
  extra?: Partial<OrchestrationV2ConversationMessage>,
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(`message-${threadId}`),
    threadId,
    text,
    role: "assistant",
    attachments: [],
    streaming: false,
    runId: null,
    nodeId: null,
    createdBy: "agent",
    creationSource: "provider",
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

function tool(threadId: ThreadId, toolName: string, output: unknown) {
  return {
    id: TurnItemId.make(`${threadId}-${toolName}`),
    type: "dynamic_tool",
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: later,
    updatedAt: later,
    toolName,
    input: {},
    output,
  } satisfies OrchestrationV2TurnItem;
}

it.effect("从只读快照保留原附件、HTML 工具结果和 Markdown 本地媒体", () =>
  Effect.gen(function* () {
    const candidates = selectMediaThreads([shell(first)], [project()], new Map([[local, access]]));
    const image = {
      type: "image",
      id: ChatAttachmentId.make("photo"),
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 50,
    } as const;
    const html = {
      type: "file",
      id: ChatAttachmentId.make("raw"),
      name: "raw.htm",
      mimeType: "application/octet-stream",
      sizeBytes: 50,
    } as const;
    const reference = {
      attachmentId: "rendered",
      title: "质量报告",
      height: 300,
      heights: [[640, 420]],
    } as const;
    const render = tool(first, "mcp__t3-code__html_render", [
      { type: "text", text: JSON.stringify({ htmlRender: reference }) },
    ]);
    const send = tool(first, "mcp__t3-code__send_to_user", [
      {
        type: "text",
        text: JSON.stringify({ sentMessage: "[阶段报告](./sent.html) 和 /tmp/sent.png" }),
      },
    ]);
    const markdown = [
      "[报告](</tmp/交付 (复核).html:12>)",
      "![截图][asset] [同一张](./图%20片.png#L3)",
      "[asset]: ./图%20片.png",
      "[沙箱](sandbox:/mnt/data/plot.webp)",
      "[从 URL 打开](file:///Users/tester/Charts/plot.svg)",
      "裸路径 **/tmp/literal%20.png** 和 [同个文件](/tmp/literal%2520.png)",
      "![网上图片](https://example.com/ignored.png) [外网](//example.com/ignored.html)",
      "https://example.com/tmp/outside.html 和 [/tmp/label-only.png](https://example.com)",
      "[网络共享](file://nas/share/ignored.png) ![内联数据](data:image/png;base64,ABC)",
      "`[内联代码](/tmp/inline.html)` 和 `/tmp/inline-bare.png`",
      "",
      "> ~~~markdown",
      "> ![代码里的图片](/tmp/fenced.png)",
      "> /tmp/fenced-bare.png",
      "> ~~~",
      "",
      "    [缩进代码](/tmp/indented.html)",
    ].join("\n");
    const { items, failed } = yield* loadMediaThreads(candidates, () =>
      Effect.succeed({
        thread: thread(first, "/repo-worktree"),
        messages: [
          message(first, markdown),
          message(first, "[用户输入](/tmp/user-input.html)", {
            role: "user",
            attachments: [image, html],
          }),
          message(second, "[继承内容](/tmp/inherited.html)"),
        ],
        turnItems: [
          render,
          send,
          tool(first, "some-tool", {
            htmlRender: { ...reference, attachmentId: "wrong-tool" },
            sentMessage: "[其他工具的链接](/tmp/wrong-tool.html)",
          }),
        ],
      }),
    );

    expect(failed).toBe(false);
    expect(items[0]).toMatchObject({
      htmlRender: reference,
      kind: "html",
      createdAt: DateTime.formatIso(later),
    });
    expect(items.filter((item) => item.path).map((item) => item.path)).toEqual([
      "/repo-worktree/sent.html",
      "/tmp/sent.png",
      "/tmp/交付 (复核).html",
      "/repo-worktree/图 片.png",
      "/mnt/data/plot.webp",
      "/Users/tester/Charts/plot.svg",
      "/tmp/literal%20.png",
    ]);
    expect(items.filter((item) => item.attachment).map((item) => [item.kind, item.name])).toEqual([
      ["image", "photo.png"],
      ["html", "raw.htm"],
    ]);
    expect(items.find((item) => item.name === "photo.png")?.attachment).toBe(image);
    expect(
      items.every((item) => item.cwd === "/repo-worktree" && item.threadRef.threadId === first),
    ).toBe(true);
  }),
);

it.effect("跨会话保留相同路径和附件，隔离环境权限及快照失败", () =>
  Effect.gen(function* () {
    const unavailable = ThreadId.make("unavailable");
    const hidden = EnvironmentId.make("hidden");
    const candidates = selectMediaThreads(
      [
        shell(first),
        shell(first, remote, later),
        shell(second),
        shell(unavailable),
        shell(first, hidden),
      ],
      [project(), project(remote), project(hidden)],
      new Map([
        [local, access],
        [remote, { ...access, canReadPaths: false }],
      ]),
    );
    const load = ({ threadRef }: (typeof candidates)[number]) => {
      if (threadRef.threadId === unavailable) return Effect.fail("snapshot unavailable");
      const reply = message(threadRef.threadId, "[报告](./output.html) 与 /repo/output.html", {
        createdAt: threadRef.environmentId === remote ? later : now,
        attachments: [
          {
            type: "image",
            id: ChatAttachmentId.make("same-id"),
            name: "photo.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ],
      });
      return Effect.succeed({
        thread: thread(threadRef.threadId),
        messages: [reply, { ...reply, id: MessageId.make("repeat") }],
        turnItems:
          threadRef.environmentId === remote
            ? [
                tool(first, "mcp__t3-code__send_to_user", {
                  sentMessage: "[私有文件](/tmp/private.html)",
                }),
              ]
            : [],
      });
    };

    expect(candidates.map(({ threadRef }) => threadRef.environmentId)).toEqual([
      remote,
      local,
      local,
      local,
    ]);
    const { items, failed } = yield* loadMediaThreads(candidates, load);
    expect(failed).toBe(true);
    expect(
      items.map(({ threadRef, path, kind }) => [
        threadRef.environmentId,
        threadRef.threadId,
        path,
        kind,
      ]),
    ).toEqual([
      [remote, first, undefined, "image"],
      [local, first, undefined, "image"],
      [local, first, "/repo/output.html", "html"],
      [local, second, undefined, "image"],
      [local, second, "/repo/output.html", "html"],
    ]);
    expect(new Set(items.map(({ id }) => id)).size).toBe(5);
  }),
);

it.effect("限制候选会话数和并发读取数", () =>
  Effect.gen(function* () {
    const shells = Array.from({ length: 30 }, (_, index) =>
      shell(ThreadId.make(`thread-${index}`)),
    );
    const candidates = selectMediaThreads(
      [...shells, shell(shells[0]!.id, local, later)],
      [project()],
      new Map([[local, access]]),
    );
    const firstBatchStarted = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const requested: ThreadId[] = [];
    const load = loadMediaThreads(candidates, ({ threadRef }) =>
      Effect.gen(function* () {
        requested.push(threadRef.threadId);
        if (requested.length === 4) yield* Deferred.succeed(firstBatchStarted, undefined);
        yield* Deferred.await(release);
        return null;
      }),
    );

    const reader = yield* Effect.forkChild(load);
    yield* Deferred.await(firstBatchStarted);
    expect(requested).toEqual(shells.slice(0, 4).map(({ id }) => id));
    yield* Deferred.succeed(release, undefined);
    const result = yield* Fiber.join(reader);
    expect(result).toEqual({ items: [], failed: false });
    expect(requested).toEqual(shells.slice(0, 24).map(({ id }) => id));
  }),
);
