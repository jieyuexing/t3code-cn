// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type TerminalEvent } from "@t3tools/contracts/terminal";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import * as ProcessRunner from "../processRunner.ts";
import {
  makePrepareTerminalLaunch,
  ThreadWorktreeRestore,
} from "../workspace/restoreMissingWorktree.ts";
import * as TerminalManager from "./Manager.ts";

class FakePtyProcess implements PtyAdapter.PtyProcess {
  readonly pid: number;
  readonly writes: Array<string | Buffer> = [];
  readonly resizeCalls: Array<{ cols: number; rows: number }> = [];
  killed = false;
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(event: PtyAdapter.PtyExitEvent) => void>();

  constructor(pid: number) {
    this.pid = pid;
  }

  write(data: string | Buffer): void {
    this.writes.push(data);
  }

  resize(cols: number, rows: number): void {
    this.resizeCalls.push({ cols, rows });
  }

  kill(): void {
    this.killed = true;
    for (const listener of this.exitListeners) listener({ exitCode: 0, signal: null });
  }

  onData(callback: (data: string) => void): () => void {
    this.dataListeners.add(callback);
    return () => {
      this.dataListeners.delete(callback);
    };
  }

  onExit(callback: (event: PtyAdapter.PtyExitEvent) => void): () => void {
    this.exitListeners.add(callback);
    return () => {
      this.exitListeners.delete(callback);
    };
  }

  emitData(data: string): void {
    for (const listener of this.dataListeners) listener(data);
  }
}

class FakePtyAdapter {
  readonly processes: FakePtyProcess[] = [];
  readonly spawnInputs: PtyAdapter.PtySpawnInput[] = [];
  private nextPid = 9500;

  spawn(
    input: PtyAdapter.PtySpawnInput,
  ): Effect.Effect<PtyAdapter.PtyProcess, PtyAdapter.PtySpawnError> {
    this.spawnInputs.push(input);
    const proc = new FakePtyProcess(this.nextPid++);
    this.processes.push(proc);
    return Effect.succeed(proc);
  }
}

const layerTest = ProcessRunner.layer.pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(Layer.mock(ThreadWorktreeRestore)({})),
);

it.layer(layerTest)("EnvironmentTerminal Manager verification", (it) => {
  it.effect(
    "persists history, resists thread cleanup, reattaches live/after restart, and cleans up on explicit close",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-env-term-" });
        const homeDir = path.join(baseDir, "home");
        const logsDir = path.join(baseDir, "logs", "terminals");
        yield* fs.makeDirectory(homeDir, { recursive: true });

        const envThreadId = ThreadId.make("cn-env:env-desktop-1");
        const terminalId = "env-default";
        const pty1 = new FakePtyAdapter();

        const prepare = yield* makePrepareTerminalLaunch(() => Effect.succeed(null));
        const prepared = yield* prepare({
          threadId: envThreadId,
          terminalId,
          cwd: homeDir,
        });
        expect(prepared.input.cwd).toBe(homeDir);

        const logFile = path.join(
          logsDir,
          `terminal_${Base64Url.encode(envThreadId)}_${Base64Url.encode(terminalId)}.log`,
        );

        const writes = yield* Queue.unbounded<void>();
        const watchedFs: FileSystem.FileSystem = {
          ...fs,
          writeFileString: (filePath, data, options) =>
            fs
              .writeFileString(filePath, data, options)
              .pipe(
                Effect.tap(() =>
                  filePath.endsWith(".log") && data.length > 0
                    ? Queue.offer(writes, undefined)
                    : Effect.void,
                ),
              ),
        };

        yield* Effect.scoped(
          Effect.gen(function* () {
            const manager1 = yield* TerminalManager.makeWithOptions({
              logsDir,
              historyLineLimit: 50,
              ptyAdapter: pty1,
              foregroundProcessGroup: (pid) => Effect.succeed(pid),
              processKillGraceMs: 1,
            }).pipe(
              Effect.provideService(SpawnExecutableResolution, (command) => command),
              Effect.provideService(FileSystem.FileSystem, watchedFs),
            );

            const outputSeen = yield* Deferred.make<void>();
            const eventsRef = yield* Ref.make<ReadonlyArray<TerminalEvent>>([]);
            yield* manager1.subscribe((event) =>
              Ref.update(eventsRef, (prev) => [...prev, event]).pipe(
                Effect.andThen(
                  event.type === "output" && event.data.includes("hello-env")
                    ? Deferred.succeed(outputSeen, undefined).pipe(Effect.asVoid)
                    : Effect.void,
                ),
              ),
            );

            const opened = yield* manager1
              .open(prepared.input)
              .pipe(Effect.provideService(TerminalManager.TerminalCwdRecovery, prepared.recover));
            expect(opened.status).toBe("running");
            expect(opened.cwd).toBe(homeDir);

            pty1.processes[0]!.emitData("hello-env\n");
            yield* Deferred.await(outputSeen);
            // Advance TestClock past persist debounce so the log file is flushed to disk.
            yield* TestClock.adjust("5 seconds");
            yield* Queue.take(writes);

            // Unrelated thread close / settle must not touch cn-env:<environmentId> or its history.
            yield* manager1.close({
              threadId: "other-real-thread",
              deleteHistory: true,
            });
            yield* manager1.closeOnSettle({ threadId: "other-real-thread" });

            // Live reattach returns the snapshot with persisted history.
            const liveEvents = yield* manager1
              .attachOutputStream(
                { threadId: envThreadId, terminalId, cwd: homeDir, resume: true },
                "viewer-1",
              )
              .pipe(Stream.take(1), Stream.runCollect);
            const firstLive = liveEvents[0];
            expect(firstLive?.type).toBe("snapshot");
            if (firstLive?.type === "snapshot") {
              expect(firstLive.snapshot.history).toContain("hello-env");
            }
          }),
        );

        // Simulate server restart: new TerminalManager reading same logsDir recovers history on attach.
        const pty2 = new FakePtyAdapter();
        const manager2 = yield* Effect.scoped(
          Effect.gen(function* () {
            const mgr = yield* TerminalManager.makeWithOptions({
              logsDir,
              historyLineLimit: 50,
              ptyAdapter: pty2,
              foregroundProcessGroup: (pid) => Effect.succeed(pid),
              processKillGraceMs: 1,
            }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
            const reattached = yield* mgr
              .attachOutputStream(
                { threadId: envThreadId, terminalId, cwd: homeDir, resume: true },
                "viewer-2",
              )
              .pipe(Stream.take(1), Stream.runCollect);
            expect(reattached[0]?.type).toBe("snapshot");
            if (reattached[0]?.type === "snapshot") {
              expect(reattached[0].snapshot.history).toContain("hello-env");
            }
            expect(yield* fs.exists(logFile)).toBe(true);

            yield* mgr.close({ threadId: envThreadId, terminalId, deleteHistory: true });
            expect(yield* fs.exists(logFile)).toBe(false);
            expect(pty2.processes[0]!.killed).toBe(true);
            return mgr;
          }),
        );
        expect(manager2).toBeDefined();
      }),
  );
});
