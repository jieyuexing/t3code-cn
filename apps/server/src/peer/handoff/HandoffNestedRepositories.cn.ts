import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../../processRunner.ts";

interface RepositoryStatus {
  readonly path: string;
  readonly name: string;
  readonly uncommitted: boolean | null;
  readonly unpushed: boolean | null;
}

export class HandoffNestedRepositories extends Context.Service<
  HandoffNestedRepositories,
  {
    readonly scan: (cwd: string) => Effect.Effect<ReadonlyArray<RepositoryStatus> | null>;
  }
>()("t3/peer/handoff/HandoffNestedRepositories.cn/HandoffNestedRepositories") {}

const unreadable = { uncommitted: null, unpushed: null };

function readStatus(stdout: string) {
  const lines = stdout.split("\n");
  const head = lines.find((line) => line.startsWith("# branch.oid "));
  if (head === undefined) return unreadable;
  const ahead = lines.find((line) => line.startsWith("# branch.ab "))?.match(/\+(\d+) -\d+/)?.[1];
  return {
    uncommitted: lines.some((line) => /^(1|2|u|\?) /.test(line)),
    // 没有上游或上游引用缺失时，本地读数无法确认提交是否已推送。
    unpushed:
      head.trimEnd() === "# branch.oid (initial)"
        ? false
        : ahead === undefined
          ? null
          : Number(ahead) > 0,
  };
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const process = yield* ProcessRunner.ProcessRunner;

  const git = Effect.fn("HandoffNestedRepositories.git")(function* (
    cwd: string,
    args: ReadonlyArray<string>,
  ) {
    const result = yield* process
      .run({
        command: "git",
        args: ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
        cwd,
        timeout: "5 seconds",
        env: { GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" },
      })
      .pipe(Effect.orElseSucceed(() => null));
    return result !== null &&
      result.code === 0 &&
      !result.stdoutInvalidUtf8 &&
      !result.stdoutTruncated
      ? result.stdout
      : null;
  });

  const readRepository = Effect.fn("HandoffNestedRepositories.readRepository")(function* (
    root: string,
    relative: string,
  ) {
    if (path.isAbsolute(relative) || relative.split("/").includes("..")) return null;
    const cwd = path.resolve(root, relative);
    const dotGit = yield* fs.exists(path.join(cwd, ".git")).pipe(Effect.orElseSucceed(() => false));
    if (!dotGit) return null;
    const canonical = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => null));
    const entry = { path: relative, name: path.basename(relative) };
    if (canonical === null) return { ...entry, ...unreadable };
    const within = path.relative(root, canonical);
    if (within === "" || path.isAbsolute(within) || within.split(path.sep)[0] === "..") return null;

    // 显式指定 .git，避免损坏的嵌套仓被 Git 当成外层仓读取。
    const stdout = yield* git(cwd, [
      "--git-dir=.git",
      "--work-tree=.",
      "status",
      "--porcelain=v2",
      "--branch",
    ]);
    return { ...entry, ...(stdout === null ? unreadable : readStatus(stdout)) };
  });

  const scan = Effect.fn("HandoffNestedRepositories.scan")(function* (cwd: string) {
    const root = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => null));
    if (root === null) return null;
    const output = yield* git(root, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]);
    if (output === null) return null;
    const directories = output.split("\0").filter((entry) => entry.endsWith("/"));
    const found = yield* Effect.forEach(
      directories,
      (entry) => readRepository(root, entry.slice(0, -1)),
      { concurrency: 4 },
    );
    return found.filter((entry) => entry !== null);
  });

  return HandoffNestedRepositories.of({ scan });
});

export const layer = Layer.effect(HandoffNestedRepositories, make);
