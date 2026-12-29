import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import {
  HakenDesktopRuntime,
  hakenGetMeeting,
  hakenGetMeetingStatus,
  hakenListMeetings,
  hakenOpenNative,
  hakenTranslate,
} from "../ipc/methods/haken.cn.ts";
import {
  buildHakenNativeUrl,
  isAllowedHakenNativeUrl,
  makeHakenDesktopService,
  type HakenProcessRunInput,
  type HakenProcessRunResult,
} from "./hakenDesktop.cn.ts";

const okRun = (stdout: string): HakenProcessRunResult => ({
  stdout,
  stderr: "",
  code: 0,
  timedOut: false,
  overflow: false,
});

describe("haken native URL allowlist", () => {
  it("allows only exact settings and tool pages without query, fragment, or extra path", () => {
    for (const pane of ["general", "microphone", "transcriptions", "storage"] as const) {
      assert.equal(buildHakenNativeUrl({ kind: "settings", pane }), `haken://settings/${pane}`);
      assert.isTrue(isAllowedHakenNativeUrl(`haken://settings/${pane}`));
    }
    for (const page of [
      "selection-translation",
      "typed-lookup",
      "input-translation",
      "copy-translation",
      "web-translation",
      "vocabulary",
      "glossary",
      "launcher",
    ] as const) {
      assert.equal(buildHakenNativeUrl({ kind: "tool", page }), `haken://tools/${page}`);
      assert.isTrue(isAllowedHakenNativeUrl(`haken://tools/${page}`));
    }

    for (const rejected of [
      "haken://tools/web-translation?install=edge",
      "haken://tools/clipboard",
      "haken://diagnostics/permissions",
      "haken://settings/microphone?open=1",
      "haken://settings/microphone#section",
      "haken://user:pass@settings/microphone",
      "haken://settings:443/microphone",
      "haken://settings/unknown",
      "haken://lookup?text=hello",
      "haken://meeting/start",
      "https://example.com",
      "file:///etc/passwd",
    ]) {
      assert.isFalse(isAllowedHakenNativeUrl(rejected), `must reject ${rejected}`);
    }
  });
});

describe("makeHakenDesktopService", () => {
  it("rejects all operations on non-macOS platforms", async () => {
    let called = false;
    const service = makeHakenDesktopService({
      platform: "linux",
      resolveBinary: () => "/usr/bin/haken",
      runProcess: async () => {
        called = true;
        return okRun("[]");
      },
      openUrl: async () => {
        called = true;
        return true;
      },
    });
    assert.equal((await service.listMeetings()).ok, false);
    assert.equal((await service.getMeeting({ id: "m-1" })).ok, false);
    assert.equal((await service.getMeetingStatus()).ok, false);
    assert.equal((await service.translate({ direction: "zh_to_en", text: "你好" })).ok, false);
    assert.equal((await service.openNative({ kind: "settings", pane: "general" })).ok, false);
    assert.isFalse(called);
  });

  it("uses --caller t3-desktop for meetings, omits it for status, and extracts note sections without raw JSON", async () => {
    const calls: Array<HakenProcessRunInput> = [];
    const service = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/Users/test/.local/bin/haken",
      runProcess: async (input) => {
        calls.push(input);
        if (input.args.includes("list")) {
          return okRun(
            JSON.stringify([
              {
                id: "m-2",
                kind: "note",
                instance: "app",
                title: "Design sync",
                started_at: "2026-12-28T02:00:00Z",
                ended_at: "2026-12-28T03:00:00Z",
                link: "haken://meeting/m-2",
                excerpt: "Agreed on phase 2.",
              },
              {
                id: "m-1",
                kind: "transcript",
                instance: "app",
                title: "Standup",
                started_at: "2026-12-27T02:00:00Z",
                ended_at: "2026-12-27T02:30:00Z",
                link: null,
                excerpt: "Status check.",
              },
            ]),
          );
        }
        if (input.args.includes("get")) {
          return okRun(
            JSON.stringify({
              schema_version: 1,
              id: "m-2",
              kind: "note",
              instance: "app",
              title: "Design sync",
              started_at: "2026-12-28T02:00:00Z",
              ended_at: "2026-12-28T03:00:00Z",
              link: "haken://meeting/m-2",
              body: JSON.stringify({
                summary: "Aligned on phase 2 scope.",
                topics: [],
                decisions: [{ text: "Keep tray native.", timestamp_seconds: 12, owner: "Alice" }],
                action_items: [{ text: "Deliver patch v2", timestamp_seconds: 45, owner: "Bob" }],
                open_questions: [],
                key_statements: [],
              }),
            }),
          );
        }
        return okRun(JSON.stringify({ schema_version: 1, active: true }));
      },
      openUrl: async () => true,
    });

    const list = await service.listMeetings({ limit: 1, offset: 0, kind: "note", query: "--sync" });
    assert.isTrue(list.ok);
    if (list.ok) {
      assert.equal(list.items.length, 1);
      assert.isTrue(list.hasMore);
      assert.equal(list.items[0]?.id, "m-2");
    }
    assert.deepEqual(calls[0]?.args, [
      "--caller",
      "t3-desktop",
      "meeting",
      "list",
      "--limit",
      "2",
      "--offset",
      "0",
      "--json",
      "--kind",
      "note",
      "--query=--sync",
    ]);

    const detail = await service.getMeeting({ id: "m-2" });
    assert.isTrue(detail.ok);
    if (detail.ok) {
      assert.equal(detail.meeting.body, "Aligned on phase 2 scope.");
      assert.deepEqual(detail.meeting.noteSections, [
        {
          kind: "decisions",
          items: [{ text: "Keep tray native.", owner: "Alice", timestampSeconds: 12 }],
        },
        {
          kind: "action_items",
          items: [{ text: "Deliver patch v2", owner: "Bob", timestampSeconds: 45 }],
        },
      ]);
      assert.isFalse(detail.meeting.hasUnparsedStructured);
    }
    assert.deepEqual(calls[1]?.args, ["--caller", "t3-desktop", "meeting", "get", "m-2", "--json"]);

    const status = await service.getMeetingStatus();
    assert.isTrue(status.ok);
    if (status.ok) assert.isTrue(status.active);
    assert.deepEqual(calls[2]?.args, ["meeting", "status", "--json"]);
  });

  it("translates zh_to_en via stdin JSON without source_url and rejects bare tone labels", async () => {
    const calls: Array<HakenProcessRunInput> = [];
    const service = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/Users/test/.local/bin/haken",
      runProcess: async (input) => {
        calls.push(input);
        return okRun(
          JSON.stringify({
            schema_version: 1,
            mode: "to_en",
            provider: "local_gemma",
            options: [
              { tone: "casual", text: "Let's ship it tomorrow.", note_zh: "口语自然" },
              { tone: "formal", text: "neutral", note_zh: "bad stand-in" },
            ],
            expressions: [{ en: "ship it", zh: "上线交付" }],
          }),
        );
      },
      openUrl: async () => true,
    });

    const result = await service.translate({
      direction: "zh_to_en",
      text: "我们明天把它发出去吧",
      context: "团队群讨论",
    });
    assert.isTrue(result.ok);
    if (result.ok && result.result.direction === "zh_to_en") {
      assert.equal(result.result.options.length, 1);
      assert.equal(result.result.options[0]?.text, "Let's ship it tomorrow.");
      assert.equal(result.result.options[0]?.tone, "casual");
      assert.equal(result.result.options[0]?.noteZh, "口语自然");
      assert.deepEqual(result.result.expressions, [{ en: "ship it", zh: "上线交付" }]);
    }
    assert.deepEqual(calls[0]?.args, ["study", "compose", "--json"]);
    assert.deepEqual(JSON.parse(calls[0]?.stdin ?? "{}"), {
      text: "我们明天把它发出去吧",
      mode: "to_en",
      context: "团队群讨论",
    });
    assert.isFalse((calls[0]?.stdin ?? "").includes("source_url"));
  });

  it("translates en_to_zh via study lookup with record:false and no source_url", async () => {
    const calls: Array<HakenProcessRunInput> = [];
    const service = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/Users/test/.local/bin/haken",
      runProcess: async (input) => {
        calls.push(input);
        return okRun(
          JSON.stringify({
            schema_version: 1,
            kind: "word",
            text: "ephemeral",
            translation: "短暂的",
            translation_provider: "desktop_qwen",
            headword: "ephemeral",
            phonetics: [{ accent: "us", ipa: "/ɪˈfɛmərəl/", composed: false }],
            senses: [{ pos: "adj.", gloss_zh: "短暂的", gloss_en: "lasting a short time" }],
            unavailable: [],
          }),
        );
      },
      openUrl: async () => true,
    });

    const result = await service.translate({ direction: "en_to_zh", text: "ephemeral" });
    assert.isTrue(result.ok);
    if (result.ok && result.result.direction === "en_to_zh") {
      assert.equal(result.result.translation, "短暂的");
      assert.equal(result.result.phonetics[0]?.ipa, "/ɪˈfɛmərəl/");
      assert.equal(result.result.senses[0]?.pos, "adj.");
    }
    assert.deepEqual(calls[0]?.args, ["study", "lookup", "--json"]);
    assert.equal(calls[0]!.timeoutMs, 20_000);
    assert.deepEqual(JSON.parse(calls[0]?.stdin ?? "{}"), { text: "ephemeral", record: false });
  });

  it("maps exit 9 read_denied, study failures, and bare-label-only compose responses", async () => {
    const denied = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () => ({
        stdout: JSON.stringify({
          schema_version: 1,
          error_code: "read_denied",
          error: "voice off",
        }),
        stderr: "",
        code: 9,
        timedOut: false,
        overflow: false,
      }),
      openUrl: async () => true,
    });
    const deniedList = await denied.listMeetings();
    assert.isFalse(deniedList.ok);
    if (!deniedList.ok) assert.equal(deniedList.code, "read_denied");

    const composeTaskOff = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () => ({
        stdout: JSON.stringify({ schema_version: 1, error_code: "compose_task_off", error: "off" }),
        stderr: "",
        code: 8,
        timedOut: false,
        overflow: false,
      }),
      openUrl: async () => true,
    });
    const offResult = await composeTaskOff.translate({ direction: "zh_to_en", text: "测试一下" });
    assert.isFalse(offResult.ok);
    if (!offResult.ok) assert.equal(offResult.code, "compose_task_off");

    const bareLabelOnly = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () =>
        okRun(
          JSON.stringify({
            schema_version: 1,
            options: [{ tone: "formal", text: "formal", note_zh: "正式" }],
            expressions: [],
          }),
        ),
      openUrl: async () => true,
    });
    const bareResult = await bareLabelOnly.translate({
      direction: "zh_to_en",
      text: "这是一个很长的中文输入句子",
    });
    assert.isFalse(bareResult.ok);
    if (!bareResult.ok) assert.equal(bareResult.code, "compose_failed");
  });

  it("rejects flag-like meeting IDs, invalid pagination, and oversized compose inputs", async () => {
    const service = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () => okRun("[]"),
      openUrl: async () => true,
    });
    const badId = await service.getMeeting({ id: "--help" });
    assert.isFalse(badId.ok);
    if (!badId.ok) assert.equal(badId.code, "invalid_input");

    const badLimit = await service.listMeetings({ limit: 500 });
    assert.isFalse(badLimit.ok);
    if (!badLimit.ok) assert.equal(badLimit.code, "invalid_input");

    const tooLong = await service.translate({ direction: "zh_to_en", text: "字".repeat(2001) });
    assert.isFalse(tooLong.ok);
    if (!tooLong.ok) assert.equal(tooLong.code, "invalid_input");
  });

  it("reports missing, timeout, malformed output, and native open failure cleanly", async () => {
    const missing = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => null,
      openUrl: async () => false,
    });
    const missingRes = await missing.getMeetingStatus();
    assert.isFalse(missingRes.ok);
    if (!missingRes.ok) assert.equal(missingRes.code, "haken_missing");

    const openFail = await missing.openNative({ kind: "settings", pane: "microphone" });
    assert.isFalse(openFail.ok);
    if (!openFail.ok) assert.equal(openFail.code, "open_failed");

    const timeout = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () => ({
        stdout: "",
        stderr: "",
        code: null,
        timedOut: true,
        overflow: false,
      }),
      openUrl: async () => true,
    });
    const timeoutRes = await timeout.translate({ direction: "en_to_zh", text: "hello" });
    assert.isFalse(timeoutRes.ok);
    if (!timeoutRes.ok) assert.equal(timeoutRes.code, "haken_timeout");

    const badJson = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () => okRun("{bad"),
      openUrl: async () => true,
    });
    const badJsonRes = await badJson.listMeetings();
    assert.isFalse(badJsonRes.ok);
    if (!badJsonRes.ok) assert.equal(badJsonRes.code, "haken_bad_output");
  });

  it("parses the full model note from body JSON and flags only unknown content", async () => {
    const fullNote = {
      summary: "SUM_MARK 整体结论摘要",
      topics: [
        {
          title: "TOPIC_TITLE_MARK 托盘与权限边界",
          summary: "TOPIC_DETAIL_MARK 敏感录制控制保留在原生端",
          start_seconds: 65,
          end_seconds: 185,
        },
      ],
      decisions: [
        {
          text: "DECISION_MARK 先部署原生组件再开放设置链接",
          timestamp_seconds: 210,
          owner: "DECISION_OWNER 张三",
        },
      ],
      action_items: [
        {
          text: "ACTION_MARK 补齐完整纪要解析测试",
          timestamp_seconds: 300,
          owner: "ACTION_OWNER 李四",
        },
      ],
      open_questions: [
        {
          text: "OPENQ_MARK 旧版应用是否弹出更新提示",
          timestamp_seconds: 420,
          owner: "OPENQ_OWNER 王五",
        },
      ],
      key_statements: [
        {
          text: "KEYST_MARK 拒读后立即清空已加载正文",
          timestamp_seconds: 510,
          owner: "KEYST_OWNER 赵六",
        },
      ],
      terms: [
        {
          term: "TERM_MARK haken-desktop",
          description: "TERM_DESC_MARK 受控只读会议与翻译桌面桥接",
          heard: ["TERM_HEARD_MARK 哈肯桌面", "TERM_HEARD_2 hakun"],
          timestamp_seconds: 605,
        },
      ],
    };

    const markers = [
      "SUM_MARK",
      "TOPIC_TITLE_MARK",
      "TOPIC_DETAIL_MARK",
      "DECISION_MARK",
      "DECISION_OWNER",
      "ACTION_MARK",
      "ACTION_OWNER",
      "OPENQ_MARK",
      "OPENQ_OWNER",
      "KEYST_MARK",
      "KEYST_OWNER",
      "TERM_MARK",
      "TERM_DESC_MARK",
      "TERM_HEARD_MARK",
      "TERM_HEARD_2",
    ];

    for (const includeUnknown of [false, true]) {
      const payload = {
        schema_version: 1,
        id: "n-1",
        kind: "note",
        instance: "model",
        title: null,
        started_at: "2026-12-28T02:00:00Z",
        ended_at: "2026-12-28T02:45:00Z",
        link: null,
        body: JSON.stringify({
          ...fullNote,
          unknown_extra: includeUnknown ? "EXTRA_UNKNOWN_MARK" : undefined,
        }),
        structured: null,
      };
      const service = makeHakenDesktopService({
        platform: "darwin",
        resolveBinary: () => "/bin/haken",
        runProcess: async () => okRun(JSON.stringify(payload)),
        openUrl: async () => true,
      });
      const detail = await service.getMeeting({ id: payload.id });
      assert.isTrue(detail.ok);
      if (detail.ok) {
        const serialized = JSON.stringify(detail.meeting);
        for (const marker of markers) {
          assert.isTrue(serialized.includes(marker), `missing ${marker}`);
        }
        assert.isFalse(serialized.includes("EXTRA_UNKNOWN_MARK"));
        assert.equal(detail.meeting.hasUnparsedStructured, includeUnknown);
      }
    }
  });

  it.each(["transcript", "note"] as const)(
    "keeps the readable %s body with haken StructuredContent metadata",
    async (kind) => {
      const body = kind === "note" ? "[重要] 周五交付" : "确认范围。\n周五交付。";
      const payload = {
        schema_version: 1,
        id: "m-1",
        kind,
        instance: "app",
        title: "Review",
        started_at: "2026-01-01T08:00:00Z",
        ended_at: "2026-01-01T08:00:11Z",
        link: "haken://meeting/demo",
        body,
        structured: {
          text: body,
          source_started_at: "2026-01-01T08:00:00Z",
          source_ended_at: "2026-01-01T08:15:00Z",
          turns:
            kind === "transcript"
              ? [
                  { id: null, start: 0, end: 5, speaker: null, source: null, text: "确认范围。" },
                  { id: null, start: 7, end: 11, speaker: null, source: null, text: "周五交付。" },
                ]
              : [],
        },
      };
      const service = makeHakenDesktopService({
        platform: "darwin",
        resolveBinary: () => "/bin/haken",
        runProcess: async () => okRun(JSON.stringify(payload)),
        openUrl: async () => true,
      });
      const detail = await service.getMeeting({ id: payload.id });
      assert.isTrue(detail.ok);
      if (detail.ok) {
        assert.equal(detail.meeting.body, body);
        assert.deepEqual(detail.meeting.noteSections, []);
        assert.isFalse(detail.meeting.hasUnparsedStructured);
      }
    },
  );

  it("maps exit 2 stdout JSON clap errors to haken_outdated and exit 4 to store_migration_required without echoing raw errors", async () => {
    const outdated = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () => ({
        stdout: JSON.stringify({
          schema_version: 1,
          error: "error: unrecognized subcommand 'status'",
        }),
        stderr: "",
        code: 2,
        timedOut: false,
        overflow: false,
      }),
      openUrl: async () => true,
    });
    const statusRes = await outdated.getMeetingStatus();
    assert.isFalse(statusRes.ok);
    if (!statusRes.ok) {
      assert.equal(statusRes.code, "haken_outdated");
      assert.isFalse(statusRes.message.includes("unrecognized subcommand"));
    }
    const translateOutdated = await outdated.translate({ direction: "zh_to_en", text: "你好" });
    assert.isFalse(translateOutdated.ok);
    if (!translateOutdated.ok) {
      assert.equal(translateOutdated.code, "haken_outdated");
      assert.isFalse(translateOutdated.message.includes("unrecognized subcommand"));
    }

    const migration = makeHakenDesktopService({
      platform: "darwin",
      resolveBinary: () => "/bin/haken",
      runProcess: async () => ({
        stdout: JSON.stringify({
          schema_version: 1,
          error_code: "store_migration_required",
          error: "SECRET_PATH=/Users/test/db.sqlite needs migration",
        }),
        stderr: "",
        code: 4,
        timedOut: false,
        overflow: false,
      }),
      openUrl: async () => true,
    });
    const listMig = await migration.listMeetings();
    assert.isFalse(listMig.ok);
    if (!listMig.ok) {
      assert.equal(listMig.code, "store_migration_required");
      assert.isFalse(listMig.message.includes("SECRET_PATH"));
    }
    const transMig = await migration.translate({ direction: "en_to_zh", text: "hello" });
    assert.isFalse(transMig.ok);
    if (!transMig.ok) {
      assert.equal(transMig.code, "store_migration_required");
      assert.isFalse(transMig.message.includes("SECRET_PATH"));
    }
  });
});

describe("haken translation IPC", () => {
  it.effect(
    "prevents overlapping requests across panel remounts and releases the slot on failure",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const runtime = Layer.succeed(HakenDesktopRuntime, {
          resolveBinary: () => "/bin/haken",
          runProcess: async () => {
            if (++calls === 1) {
              started.resolve();
              await release.promise;
            }
            return okRun("invalid json");
          },
          openUrl: async () => false,
        });
        const env = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform: "darwin",
        } as DesktopEnvironment.DesktopEnvironment["Service"]);
        const translate = (text: string) =>
          hakenTranslate
            .handler({ direction: "zh_to_en", text })
            .pipe(Effect.provide(Layer.merge(env, runtime)));
        const first = yield* translate("第一次").pipe(Effect.forkChild);
        yield* Effect.promise(() => started.promise);
        const second = yield* translate("第二次");
        release.resolve();
        yield* Fiber.join(first);
        assert.include(second, { ok: false, code: "translation_busy" });
        assert.equal(calls, 1);
        assert.include(yield* translate("重试"), { ok: false, code: "haken_bad_output" });
        assert.equal(calls, 2);
      }),
  );
});

describe("haken IPC sender guard", () => {
  it.effect(
    "rejects subframe, guest senders, and invalid schemas on all 5 haken IPC channels",
    () =>
      Effect.gen(function* () {
        const mainFrame = {};
        const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
        const ipcLayer = DesktopIpc.layer({
          removeHandler: (channel) => void handlers.delete(channel),
          handle: (channel, listener) => void handlers.set(channel, listener),
          removeAllListeners: () => undefined,
          on: () => undefined,
        }).pipe(
          Layer.provide(
            Layer.succeed(ElectronWindow.ElectronWindow, {
              main: Effect.succeedSome({
                webContents: { id: 7, mainFrame },
              } as unknown as Electron.BrowserWindow),
            } as ElectronWindow.ElectronWindow["Service"]),
          ),
        );
        const envLayer = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform: "linux",
        } as DesktopEnvironment.DesktopEnvironment["Service"]);
        const runtimeLayer = Layer.succeed(HakenDesktopRuntime, {
          openUrl: async () => false,
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const ipc = yield* DesktopIpc.DesktopIpc;
            yield* ipc.handle(hakenListMeetings);
            yield* ipc.handle(hakenGetMeeting);
            yield* ipc.handle(hakenGetMeetingStatus);
            yield* ipc.handle(hakenTranslate);
            yield* ipc.handle(hakenOpenNative);

            for (const [channel, payload] of [
              [hakenListMeetings.channel, undefined],
              [hakenGetMeeting.channel, { id: "m-1" }],
              [hakenGetMeetingStatus.channel, undefined],
              [hakenTranslate.channel, { direction: "zh_to_en", text: "你好" }],
              [hakenOpenNative.channel, { kind: "settings", pane: "general" }],
            ] as const) {
              const listener = handlers.get(channel)!;
              const subframe = yield* Effect.promise(() =>
                Promise.resolve(listener({ sender: { id: 7 }, senderFrame: {} }, payload)).then(
                  () => "allowed",
                  () => "rejected",
                ),
              );
              const guest = yield* Effect.promise(() =>
                Promise.resolve(listener({ sender: { id: 99 }, senderFrame: {} }, payload)).then(
                  () => "allowed",
                  () => "rejected",
                ),
              );
              assert.equal(subframe, "rejected", `${channel} must reject subframes`);
              assert.equal(guest, "rejected", `${channel} must reject preview/guest windows`);

              const trusted = yield* Effect.promise(
                () =>
                  Promise.resolve(
                    listener({ sender: { id: 7 }, senderFrame: mainFrame }, payload),
                  ) as Promise<{ ok: boolean; code?: string }>,
              );
              assert.isFalse(trusted.ok);
              assert.equal(trusted.code, "unsupported_platform");
            }

            const badTool = yield* Effect.promise(() =>
              Promise.resolve(
                handlers.get(hakenOpenNative.channel)!(
                  { sender: { id: 7 }, senderFrame: mainFrame },
                  { kind: "tool", page: "clipboard" },
                ),
              ).then(
                () => "allowed",
                () => "rejected",
              ),
            );
            const badId = yield* Effect.promise(() =>
              Promise.resolve(
                handlers.get(hakenGetMeeting.channel)!(
                  { sender: { id: 7 }, senderFrame: mainFrame },
                  { id: "--help" },
                ),
              ).then(
                () => "allowed",
                () => "rejected",
              ),
            );
            assert.equal(badTool, "rejected");
            assert.equal(badId, "rejected");
          }).pipe(Effect.provide(Layer.mergeAll(ipcLayer, envLayer, runtimeLayer))),
        );
      }),
  );
});
