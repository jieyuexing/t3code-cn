// oxlint-disable effecttsgo/node-builtin-import -- 写入隔离的 haken 测试程序并读取样本。
// oxlint-disable effecttsgo/global-fetch-in-effect -- 通过本机 HTTP 请求验证真实路由。
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  BROWSER_STUDY_PATH,
  companyPatternsOf,
  HAKEN_BIN_ENV,
  HAKEN_STUDY_COMMANDS,
  makeBrowserStudyRouteLayer,
  probeHaken,
  runHakenStudy,
  studySiteBlock,
} from "./browserStudyHttp.cn.ts";

// Golden stdout from the real haken binary (contract §6.1), shared with the desktop card tests.
const GOLDEN_DIR = NodePath.resolve(
  import.meta.dirname,
  "../../../desktop/src/preview/study/fixtures",
);

const stubDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-haken-stub-"));
const stub = (name: string, body: string) => {
  const file = NodePath.join(stubDir, name);
  NodeFS.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
};
const golden = (name: string, exitCode: number) =>
  stub(
    `golden-${name}`,
    `cat >/dev/null\ncat '${NodePath.join(GOLDEN_DIR, `${name}.json`)}'\nexit ${exitCode}`,
  );

const run = (binary: string, timeoutMs: number = HAKEN_STUDY_COMMANDS.lookup.timeoutMs) =>
  Effect.gen(function* () {
    const runner = yield* ProcessRunner.ProcessRunner;
    return yield* runHakenStudy(runner, {
      args: HAKEN_STUDY_COMMANDS.lookup.args,
      stdin: JSON.stringify({ text: "serendipity" }),
      timeoutMs,
      env: { [HAKEN_BIN_ENV]: binary },
    });
  }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer))));

describe("runHakenStudy", () => {
  it.live("returns haken's card and haken's own error codes", () =>
    Effect.gen(function* () {
      const ok = yield* run(golden("lookup-serendipity", 0));
      expect(ok.status).toBe("ok");
      expect(ok.status === "ok" && ok.data.kind).toBe("word");

      const noResult = yield* run(golden("lookup-unknown-word-no-translation", 8));
      expect(noResult).toMatchObject({ status: "error", code: "study_no_result" });

      const invalid = yield* run(golden("lookup-invalid-input", 7));
      expect(invalid).toMatchObject({ status: "error", code: "study_invalid_input" });

      const composed = yield* run(golden("compose-to-en", 0));
      expect(composed).toMatchObject({ status: "ok", data: { mode: "to_en" } });

      const taskOff = yield* run(golden("compose-task-off", 8));
      expect(taskOff).toMatchObject({ status: "error", code: "compose_task_off" });
    }),
  );

  it.live("reports the three T3-side states", () =>
    Effect.gen(function* () {
      const missing = yield* run(NodePath.join(stubDir, "not-installed"));
      expect(missing).toMatchObject({ status: "error", code: "haken_missing" });

      const slow = yield* run(stub("slow", "sleep 5"), 300);
      expect(slow).toMatchObject({ status: "error", code: "haken_timeout" });

      const garbage = yield* run(stub("garbage", "echo 'not json'"));
      expect(garbage).toMatchObject({ status: "error", code: "haken_bad_output" });

      const wrongVersion = yield* run(stub("v2", `echo '{"schema_version":2,"kind":"word"}'`));
      expect(wrongVersion).toMatchObject({ status: "error", code: "haken_bad_output" });

      const outdated = yield* run(stub("old", OLD_HAKEN));
      expect(outdated).toMatchObject({ status: "error", code: "haken_outdated" });
    }),
  );
});

// What clap prints when a haken build predates the `study` subcommand.
const OLD_HAKEN = `echo "error: unrecognized subcommand 'study'" >&2\nexit 2`;

describe("probeHaken", () => {
  const probe = (env: NodeJS.ProcessEnv) =>
    Effect.gen(function* () {
      return yield* probeHaken(yield* ProcessRunner.ProcessRunner, env);
    }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer))));

  it.live("tells a usable haken from a missing or outdated one", () =>
    Effect.gen(function* () {
      expect(yield* probe({ [HAKEN_BIN_ENV]: stub("new", "echo usage") })).toBe("ok");
      expect(yield* probe({ [HAKEN_BIN_ENV]: stub("old-probe", OLD_HAKEN) })).toBe(
        "haken_outdated",
      );
      expect(yield* probe({ PATH: "", HOME: NodePath.join(stubDir, "nobody") })).toBe(
        "haken_missing",
      );
    }),
  );

  it.live("finds ~/.local/bin/haken when the login-shell PATH never arrived", () =>
    Effect.gen(function* () {
      const home = NodePath.join(stubDir, "home");
      NodeFS.mkdirSync(NodePath.join(home, ".local", "bin"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(home, ".local", "bin", "haken"),
        "#!/bin/sh\necho usage\n",
        {
          mode: 0o755,
        },
      );
      expect(yield* probe({ PATH: "/usr/bin:/bin", HOME: home })).toBe("ok");
    }),
  );
});

describe("studySiteBlock", () => {
  const patterns = companyPatternsOf({
    version: 1,
    rules: [
      { tag: "ETECH", titlePatterns: ["(?<![a-z0-9])(?:jira|redmine)(?![a-z0-9])"] },
      { tag: "OTHER", titlePatterns: ["github"] },
    ],
  });

  it("skips intranet hosts and company sites, and looks up ordinary pages", () => {
    for (const url of [
      "http://localhost:3000/",
      "http://printer.local/",
      "http://10.1.2.3/",
      "http://172.20.0.1/",
      "http://192.168.1.10/",
      "http://[::1]:8080/",
    ]) {
      expect(studySiteBlock(url, undefined, patterns), url).toBe("intranet");
    }
    expect(studySiteBlock("https://jira.example.co.jp/browse/X-1", undefined, patterns)).toBe(
      "company",
    );
    expect(studySiteBlock("https://tracker.example.com/", "Redmine - Issues", patterns)).toBe(
      "company",
    );
    expect(studySiteBlock("https://x.com/someone/status/1", "Post on X", patterns)).toBeNull();
    expect(studySiteBlock("https://github.com/", undefined, patterns)).toBeNull();
    expect(studySiteBlock("file:///etc/hosts", undefined, patterns)).toBe("unsupported");
  });
});

// Contract §6.3: the real route spawning the real haken binary. Opt in with
// T3CODE_TEST_KEEP_PROVIDER_ENV=1 T3CODE_CN_HAKEN_LIVE=<scratch data dir>; history and vocabulary land there.
const LIVE_DATA_DIR = process.env.T3CODE_CN_HAKEN_LIVE;

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "browser-study-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const serveLive = (env: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const routeLayer = makeBrowserStudyRouteLayer({
      env,
      loadRules: () => ({
        version: 1,
        rules: [{ tag: "ETECH", titlePatterns: ["(?<![a-z0-9])jira(?![a-z0-9])"] }],
      }),
    });
    const auth = yield* Layer.build(authLayer);
    const session = yield* Context.get(auth, SessionStore.SessionStore).issue({
      scopes: AuthStandardClientScopes,
      method: "bearer-access-token",
    });
    const services = yield* Layer.build(
      HttpRouter.serve(routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(
          Layer.succeed(
            EnvironmentAuth.EnvironmentAuth,
            Context.get(auth, EnvironmentAuth.EnvironmentAuth),
          ),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const server = Context.get(services, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address);
    return (path: string, body: unknown) =>
      Effect.promise(() =>
        fetch(`${origin}${BROWSER_STUDY_PATH}/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${session.token}` },
          body: JSON.stringify(body),
        }).then((response) => response.json() as Promise<Record<string, unknown>>),
      );
  });

describe("browser study route with a stub haken", () => {
  // Records what the route hands haken, then answers with a golden sample.
  const recordDir = NodeFS.mkdtempSync(NodePath.join(stubDir, "record-"));
  const recorder = stub(
    "recorder",
    [
      `printf '%s\\n' "$@" > '${recordDir}/args'`,
      // `vocab add` takes no stdin, so only `study` commands wait for it.
      `[ "$1" = study ] && cat > '${recordDir}/stdin'`,
      `cat '${NodePath.join(GOLDEN_DIR, "compose-polish.json")}'`,
    ].join("\n"),
  );
  const recorded = (name: "args" | "stdin") =>
    NodeFS.readFileSync(NodePath.join(recordDir, name), "utf8");
  const post = (path: string, body: unknown) =>
    Effect.flatMap(serveLive({ [HAKEN_BIN_ENV]: recorder }), (call) => call(path, body)).pipe(
      Effect.scoped,
    );

  it.live("composes with contract keys only, and skips company pages", () =>
    Effect.gen(function* () {
      const result = yield* post("compose", {
        text: "I am very agree with you.",
        pageUrl: "https://x.com/someone/status/1",
        pageTitle: "Post on X",
      });
      expect(result).toMatchObject({ status: "ok", data: { mode: "polish" } });
      expect(recorded("args").split("\n")).toEqual(["study", "compose", "--json", ""]);
      expect(JSON.parse(recorded("stdin"))).toEqual({
        text: "I am very agree with you.",
        source_url: "https://x.com/someone/status/1",
      });

      const skipped = yield* post("compose", {
        text: "谢谢分享",
        pageUrl: "https://jira.example.com/browse/X-1",
      });
      expect(skipped).toEqual({ status: "skipped", reason: "company" });
    }),
  );

  it.live("quick-composes with --quick, no context, and skips company pages", () =>
    Effect.gen(function* () {
      const result = yield* post("compose-quick", {
        text: "谢谢分享",
        context: "不该出现的上下文",
        pageUrl: "https://x.com/someone/status/1",
        pageTitle: "Post on X",
      });
      expect(result).toMatchObject({ status: "ok" });
      expect(recorded("args").split("\n")).toEqual(["study", "compose", "--quick", "--json", ""]);
      expect(JSON.parse(recorded("stdin"))).toEqual({
        text: "谢谢分享",
        source_url: "https://x.com/someone/status/1",
      });

      const skipped = yield* post("compose-quick", {
        text: "谢谢分享",
        pageUrl: "http://192.168.1.10/",
      });
      expect(skipped).toEqual({ status: "skipped", reason: "intranet" });
      const company = yield* post("compose-quick", {
        text: "谢谢分享",
        pageUrl: "https://jira.example.com/browse/X-1",
      });
      expect(company).toEqual({ status: "skipped", reason: "company" });
      const invalid = yield* post("compose-quick", { text: "  ", pageUrl: "https://x.com/" });
      expect(invalid).toEqual({ error: "The request body is not valid." });
    }),
  );

  it.live("reports an old haken without --quick as haken_outdated", () =>
    Effect.gen(function* () {
      const old = stub(
        "old-haken",
        `cat >/dev/null
cat <<'EOF'
{"schema_version":1,"error":"error: unexpected argument '--quick' found"}
EOF
exit 2`,
      );
      const outdated = yield* Effect.flatMap(serveLive({ [HAKEN_BIN_ENV]: old }), (call) =>
        call("compose-quick", { text: "谢谢", pageUrl: "https://x.com/" }),
      ).pipe(Effect.scoped);
      expect(outdated).toMatchObject({ status: "error", code: "haken_outdated" });
    }),
  );

  it.live("keeps the expression's note in the vocabulary book", () =>
    Effect.gen(function* () {
      const result = yield* post("vocab", {
        word: "strongly agree",
        translation: "强烈同意",
        note: "[expr] 修正语法错误",
        pageUrl: "https://x.com/someone/status/1",
      });
      expect(result.status).toBe("ok");
      const args = recorded("args").trim().split("\n");
      expect(args.slice(0, 3)).toEqual(["vocab", "add", "--json"]);
      expect(args.slice(args.indexOf("--note"), args.indexOf("--note") + 2)).toEqual([
        "--note",
        "[expr] 修正语法错误",
      ]);
      expect(args.slice(args.indexOf("--source"), args.indexOf("--source") + 2)).toEqual([
        "--source",
        "x.com",
      ]);
    }),
  );
});

describe.skipIf(LIVE_DATA_DIR === undefined)("browser study route against the real haken", () => {
  const env = { ...process.env, HAKEN_DATA_DIR: LIVE_DATA_DIR };
  const page = { pageUrl: "https://www.example.com/article", pageTitle: "Example article" };
  const post = (path: string, body: unknown) =>
    Effect.flatMap(serveLive(env), (call) => call(path, body)).pipe(Effect.scoped);

  it.live("looks up serendipity", () =>
    Effect.gen(function* () {
      const result = yield* post("lookup", {
        text: "serendipity",
        context: "Finding that old letter was pure serendipity.",
        ...page,
      });
      expect(result).toMatchObject({ status: "ok", data: { kind: "word", schema_version: 1 } });
    }),
  );

  it.live("looks up take off", () =>
    Effect.gen(function* () {
      const result = yield* post("lookup", { text: "take off", ...page });
      expect(result).toMatchObject({ status: "ok", data: { kind: "phrase" } });
    }),
  );

  it.live("looks up run, whose spelling is also pinyin", () =>
    Effect.gen(function* () {
      const result = yield* post("lookup", {
        text: "run",
        context: "I run every morning.",
        ...page,
      });
      expect(result).toMatchObject({
        status: "ok",
        data: { kind: "word", phonetics: [{ accent: "uk" }, { accent: "us" }] },
      });
    }),
  );

  it.live("translates a sentence", () =>
    Effect.gen(function* () {
      const result = yield* post("lookup", {
        text: "The meeting was postponed because of the storm.",
        ...page,
      });
      expect(result).toMatchObject({ status: "ok", data: { kind: "sentence" } });
    }),
  );

  it.live("looks up a word no dictionary has", () =>
    Effect.gen(function* () {
      const result = yield* post("lookup", { text: "qwzxv", ...page });
      expect(result.status === "ok" || result.code === "study_no_result").toBe(true);
    }),
  );

  it.live("explains a word", () =>
    Effect.gen(function* () {
      const result = yield* post("explain", { text: "serendipity" });
      expect(result).toMatchObject({ status: "ok", data: { kind: "word" } });
    }),
  );

  it.live("adds a word to the vocabulary book", () =>
    Effect.gen(function* () {
      const result = yield* post("vocab", {
        word: "serendipity",
        translation: "机缘巧合",
        ...page,
      });
      expect(result).toMatchObject({ status: "ok", data: { added: expect.any(Boolean) } });
    }),
  );

  const reply = { pageUrl: "https://x.com/someone/status/1", pageTitle: "Post on X" };

  it.live("turns a Chinese reply into English", () =>
    Effect.gen(function* () {
      const result = yield* post("compose", {
        text: "谢谢分享，这个办法帮我省了不少时间，回头试试再来反馈。",
        ...reply,
      });
      expect(result).toMatchObject({
        status: "ok",
        data: { mode: "to_en", changes: [], schema_version: 1 },
      });
    }),
  );

  it.live("polishes an English reply", () =>
    Effect.gen(function* () {
      const result = yield* post("compose", {
        text: "I am very agree with your opinion, but we should discuss about it more.",
        ...reply,
      });
      expect(result).toMatchObject({ status: "ok", data: { mode: "polish", schema_version: 1 } });
    }),
  );

  it.live("keeps an expression with its note", () =>
    Effect.gen(function* () {
      const result = yield* post("vocab", {
        word: "report back",
        translation: "反馈情况",
        note: "[expr] 口语",
        ...reply,
      });
      expect(result).toMatchObject({ status: "ok", data: { added: expect.any(Boolean) } });
    }),
  );

  it.live("skips company pages without calling haken", () =>
    Effect.gen(function* () {
      const result = yield* post("lookup", {
        text: "serendipity",
        pageUrl: "https://jira.example.com/browse/X-1",
      });
      expect(result).toEqual({ status: "skipped", reason: "company" });
    }),
  );

  it.live("reports haken_missing when the binary is gone", () =>
    Effect.gen(function* () {
      const call = yield* serveLive({ ...env, [HAKEN_BIN_ENV]: NodePath.join(stubDir, "gone") });
      const result = yield* call("lookup", { text: "serendipity", ...page });
      expect(result).toMatchObject({ status: "error", code: "haken_missing" });
    }).pipe(Effect.scoped),
  );
});
