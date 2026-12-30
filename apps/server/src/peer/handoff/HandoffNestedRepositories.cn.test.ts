import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../../processRunner.ts";
import * as HandoffNestedRepositories from "./HandoffNestedRepositories.cn.ts";

const git = Effect.fn("HandoffNestedRepositoriesTest.git")(function* (
  cwd: string,
  ...args: string[]
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const result = yield* runner.run({
    command: "git",
    cwd,
    args: [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
  });
  expect(result.code, result.stderr).toBe(0);
});

const createRepository = Effect.fn("HandoffNestedRepositoriesTest.createRepository")(function* (
  cwd: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(cwd, { recursive: true });
  yield* git(cwd, "init", "--initial-branch=main");
  yield* git(cwd, "commit", "--allow-empty", "-m", "initial");
});

const setUpstream = (cwd: string) =>
  Effect.gen(function* () {
    yield* git(cwd, "remote", "add", "origin", "https://example.test/fixture.git");
    yield* git(cwd, "update-ref", "refs/remotes/origin/main", "HEAD");
    yield* git(cwd, "config", "branch.main.remote", "origin");
    yield* git(cwd, "config", "branch.main.merge", "refs/heads/main");
  });

const gitLayer = ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer));
const scanLayer = HandoffNestedRepositories.layer.pipe(Layer.provideMerge(gitLayer));

it.live("发现第三层忽略仓，保留本地 Git 状态与无法确认的结果", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "handoff-nested-" });
    const root = path.join(dir, "root");
    const empty = path.join(dir, "empty");
    yield* createRepository(root);
    yield* createRepository(empty);
    const nested = [
      "host/t3/clean",
      "host/t3/dirty",
      "ahead",
      "no-upstream",
      "broken",
      "ignored-cache",
      "code",
    ];
    yield* fs.writeFileString(
      path.join(root, ".gitignore"),
      nested.map((entry) => `/${entry}/\n`).join(""),
    );
    yield* git(root, "add", ".gitignore");
    yield* git(root, "commit", "-m", "ignore local folders");
    for (const name of nested.slice(0, 4)) {
      const cwd = path.join(root, name);
      yield* createRepository(cwd);
      if (name !== "no-upstream") yield* setUpstream(cwd);
    }
    yield* git(path.join(root, "ahead"), "commit", "--allow-empty", "-m", "ahead of tracking ref");
    yield* fs.writeFileString(
      path.join(root, "host/t3/dirty/private-file.txt"),
      "fake private contents",
    );
    yield* fs.makeDirectory(path.join(root, "broken", ".git"), { recursive: true });
    yield* fs.makeDirectory(path.join(root, "ignored-cache"), { recursive: true });

    yield* createRepository(path.join(root, "code/skills/pages"));
    yield* setUpstream(path.join(root, "code/skills/pages"));
    yield* createRepository(path.join(root, "code/.local/hidden"));
    yield* createRepository(path.join(root, "code/node_modules/hidden"));
    yield* createRepository(path.join(root, "code/skills/pages/inner"));
    yield* createRepository(path.join(root, "code/a/b/c/d"));
    if ((yield* HostProcess.Platform) !== "win32") {
      yield* fs.symlink(path.join(root, "code/skills/pages"), path.join(root, "code/alias"));
    }
    const service = yield* HandoffNestedRepositories.HandoffNestedRepositories;
    expect(yield* service.scan(root)).toEqual({
      incomplete: false,
      repositories: [
        { path: "ahead", name: "ahead", uncommitted: false, unpushed: true },
        { path: "broken", name: "broken", uncommitted: null, unpushed: null },
        { path: "code/skills/pages", name: "pages", uncommitted: true, unpushed: false },
        { path: "host/t3/clean", name: "clean", uncommitted: false, unpushed: false },
        { path: "host/t3/dirty", name: "dirty", uncommitted: true, unpushed: false },
        { path: "no-upstream", name: "no-upstream", uncommitted: false, unpushed: null },
      ],
    });
    expect(yield* service.scan(empty)).toEqual({ repositories: [], incomplete: false });
  }).pipe(Effect.provide(scanLayer)),
);

it.live("非 Git 会话目录返回空结果", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "handoff-plain-" });
    const runner = yield* ProcessRunner.ProcessRunner;
    // 临时目录可能位于检出内，隔开夹具和它外面的真实仓。
    const fixtureRunner = Layer.succeed(ProcessRunner.ProcessRunner, {
      ...runner,
      run: (input) =>
        runner.run({
          ...input,
          env: { GIT_CEILING_DIRECTORIES: path.dirname(dir), ...input.env },
        }),
    });
    yield* HandoffNestedRepositories.HandoffNestedRepositories.use((service) =>
      Effect.gen(function* () {
        expect(yield* service.scan(dir)).toEqual({ repositories: [], incomplete: false });
        yield* createRepository(dir);
        const child = path.join(dir, "plain");
        yield* fs.makeDirectory(child);
        expect(yield* service.scan(child)).toEqual({ repositories: [], incomplete: false });
      }),
    ).pipe(Effect.provide(HandoffNestedRepositories.layer.pipe(Layer.provide(fixtureRunner))));
  }).pipe(Effect.provide(gitLayer)),
);

it.live("保留 Git 对不同属主的拒绝", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "handoff-owner-" });
    const dir = path.join(root, "other-owner");
    yield* createRepository(root);
    yield* fs.writeFileString(path.join(root, ".gitignore"), "/other-owner/\n");
    yield* createRepository(dir);
    const runner = yield* ProcessRunner.ProcessRunner;
    const fixtureRunner = Layer.succeed(ProcessRunner.ProcessRunner, {
      ...runner,
      run: (input) =>
        input.args.includes("status")
          ? runner.run({
              ...input,
              args: ["-c", "safe.directory=", ...input.args],
              env: { ...input.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" },
            })
          : runner.run(input),
    });
    const result = yield* HandoffNestedRepositories.HandoffNestedRepositories.use((service) =>
      service.scan(root),
    ).pipe(Effect.provide(HandoffNestedRepositories.layer.pipe(Layer.provide(fixtureRunner))));
    expect(result).toEqual({
      repositories: [
        { path: "other-owner", name: "other-owner", uncommitted: null, unpushed: null },
      ],
      incomplete: false,
    });
  }).pipe(Effect.provide(gitLayer)),
);

it.live("8 秒内返回已完成的状态，未完成状态保持未知", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "handoff-time-limit-" });
    yield* createRepository(root);
    const names = ["fast", "slow1", "slow2", "slow3", "slow4", "slow5", "slow6"];
    yield* fs.writeFileString(
      path.join(root, ".gitignore"),
      names.map((name) => `/${name}/\n`).join(""),
    );
    for (const name of names) {
      const dir = path.join(root, name);
      // 仅在 Git 状态读取处控制时间，目录发现仍运行在真实文件系统。
      yield* createRepository(dir);
    }
    const runner = yield* ProcessRunner.ProcessRunner;
    const successfulCommand = yield* runner.run({ command: "git", args: ["--version"] });
    const fixtureRunner = Layer.succeed(ProcessRunner.ProcessRunner, {
      ...runner,
      run: (input) => {
        if (!input.args.includes("status")) return runner.run(input);
        if (input.cwd?.endsWith("fast")) {
          return Effect.succeed({
            ...successfulCommand,
            stdout: "# branch.oid abc\n# branch.ab +1 -0\n",
          });
        }
        return Effect.never;
      },
    });
    const finished = yield* HandoffNestedRepositories.HandoffNestedRepositories.use((service) =>
      service.scan(root),
    ).pipe(
      Effect.provide(HandoffNestedRepositories.layer.pipe(Layer.provide(fixtureRunner))),
      Effect.timeoutOption("9 seconds"),
    );
    expect(finished._tag).toBe("Some");
    if (finished._tag !== "Some") return;
    expect(finished.value).toEqual({
      repositories: names.map((name) => ({
        path: name,
        name,
        uncommitted: name === "fast" ? false : null,
        unpushed: name === "fast" ? true : null,
      })),
      incomplete: true,
    });
  }).pipe(Effect.provide(gitLayer)),
);

it.live("从 Git 仓内的会话目录列出独立仓，忽略会话目录本身时返回无法检查", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "handoff-monorepo-" });
    yield* createRepository(root);
    yield* fs.writeFileString(
      path.join(root, ".gitignore"),
      "/packages/app/vendor/x/\n/packages/ignored/\n",
    );
    const app = path.join(root, "packages/app");
    yield* createRepository(path.join(app, "vendor/x"));
    yield* createRepository(path.join(root, "packages/ignored/vendor/y"));
    const service = yield* HandoffNestedRepositories.HandoffNestedRepositories;
    const appResult = yield* service.scan(app);
    const ignoredResult = yield* service.scan(path.join(root, "packages/ignored"));
    expect({ app: appResult, ignored: ignoredResult }).toEqual({
      app: {
        incomplete: false,
        repositories: [{ path: "vendor/x", name: "x", uncommitted: false, unpushed: null }],
      },
      ignored: null,
    });
  }).pipe(Effect.provide(scanLayer)),
);
