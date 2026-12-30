import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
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

    const service = yield* HandoffNestedRepositories.HandoffNestedRepositories;
    expect(yield* service.scan(root)).toEqual([
      { path: "ahead", name: "ahead", uncommitted: false, unpushed: true },
      { path: "broken", name: "broken", uncommitted: null, unpushed: null },
      { path: "host/t3/clean", name: "clean", uncommitted: false, unpushed: false },
      { path: "host/t3/dirty", name: "dirty", uncommitted: true, unpushed: false },
      { path: "no-upstream", name: "no-upstream", uncommitted: false, unpushed: null },
    ]);
    expect(yield* service.scan(empty)).toEqual([]);
  }).pipe(
    Effect.provide(
      HandoffNestedRepositories.layer.pipe(
        Layer.provideMerge(ProcessRunner.layer),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
