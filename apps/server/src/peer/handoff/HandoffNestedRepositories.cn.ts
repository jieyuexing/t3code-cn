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

interface RepositoryScan {
  readonly repositories: ReadonlyArray<RepositoryStatus>;
  readonly incomplete: boolean;
}

const MAX_DIRECTORIES = 5_000;
const MAX_DEPTH = 3;
const ignoredDirectoryName = (name: string) => name.startsWith(".") || name === "node_modules";

export class HandoffNestedRepositories extends Context.Service<
  HandoffNestedRepositories,
  {
    readonly scan: (cwd: string) => Effect.Effect<RepositoryScan | null>;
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
    ceiling?: string,
  ) {
    return yield* process
      .run({
        command: "git",
        args: ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
        cwd,
        timeout: "5 seconds",
        env: {
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_LAZY_FETCH: "1",
          LC_ALL: "C",
          ...(ceiling === undefined ? {} : { GIT_CEILING_DIRECTORIES: ceiling }),
        },
      })
      .pipe(Effect.orElseSucceed(() => null));
  });

  const scan = Effect.fn("HandoffNestedRepositories.scan")(function* (cwd: string) {
    const repositories: RepositoryStatus[] = [];
    let incomplete = false;

    const check = Effect.gen(function* () {
      const root = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => null));
      if (root === null) return null;
      const ignored = yield* git(root, [
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
      ]);
      if (ignored === null) return null;
      if (ignored.code === 128 && ignored.stderr.startsWith("fatal: not a git repository")) {
        return { repositories, incomplete };
      }
      if (ignored.code !== 0 || ignored.stdoutInvalidUtf8 || ignored.stdoutTruncated) return null;

      // Git 可能只返回被整体忽略的父目录。从它向下检查，到独立仓边界即停。
      const entries = ignored.stdout.split("\0");
      // ls-files 也可能为没有跟踪文件的普通子目录列出 ./，单独确认该目录是否被忽略。
      if (entries.includes("./")) {
        const cwdIgnored = yield* git(root, ["check-ignore", "--quiet", "--", "."]);
        if (cwdIgnored?.code !== 1) return null;
      }
      const pending = entries
        .filter((entry) => entry.endsWith("/"))
        .map((entry) => entry.slice(0, -1))
        .filter((entry) => !path.isAbsolute(entry) && !entry.split("/").some(ignoredDirectoryName))
        .map((relative) => ({ relative, depth: 0 }));
      const visited = new Set<string>();
      while (pending.length > 0 && visited.size < MAX_DIRECTORIES) {
        const next = pending.pop()!;
        if (visited.has(next.relative)) continue;
        visited.add(next.relative);
        const directory = path.join(root, next.relative);
        const type = yield* fs.lstat(directory).pipe(
          Effect.map((stat) => stat.type),
          Effect.orElseSucceed(() => null),
        );
        if (type === null) incomplete = true;
        if (type !== "Directory") continue;

        const dotGit = yield* fs.lstat(path.join(directory, ".git")).pipe(
          Effect.map((stat) => stat.type),
          Effect.orElseSucceed(() => null),
        );
        if (dotGit !== null) {
          if (dotGit === "Directory" || dotGit === "File") {
            repositories.push({
              path: next.relative,
              name: path.basename(next.relative),
              ...unreadable,
            });
          }
          continue;
        }
        if (next.depth === MAX_DEPTH) continue;
        const children = yield* fs
          .readDirectoryEntries(directory)
          .pipe(Effect.orElseSucceed(() => null));
        if (children === null) {
          incomplete = true;
          continue;
        }
        for (const child of children) {
          if (
            (child.type === "Directory" || child.type === "Unknown") &&
            !ignoredDirectoryName(child.name)
          ) {
            pending.push({ relative: `${next.relative}/${child.name}`, depth: next.depth + 1 });
          }
        }
      }
      incomplete ||= pending.some((entry) => !visited.has(entry.relative));
      repositories.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      yield* Effect.forEach(
        repositories,
        (entry, index) =>
          Effect.gen(function* () {
            const directory = path.join(root, entry.path);
            // 保留 Git 属主检查与常规 status 行为，并限制查找范围以免回退到外层仓。
            const status = yield* git(
              directory,
              ["status", "--porcelain=v2", "--branch"],
              path.dirname(directory),
            );
            if (
              status !== null &&
              status.code === 0 &&
              !status.stdoutInvalidUtf8 &&
              !status.stdoutTruncated
            ) {
              repositories[index] = { ...entry, ...readStatus(status.stdout) };
            }
          }),
        { concurrency: 4, discard: true },
      );
      return { repositories, incomplete };
    });

    const outcome = yield* check.pipe(Effect.timeoutOption("8 seconds"));
    return outcome._tag === "None" ? { repositories, incomplete: true } : outcome.value;
  });

  return HandoffNestedRepositories.of({ scan });
});

export const layer = Layer.effect(HandoffNestedRepositories, make);
