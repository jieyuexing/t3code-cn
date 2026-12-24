import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { ThreadSnapshotLoader } from "@t3tools/client-runtime/state/threads";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useAllEnvironmentShellsBootstrapped } from "~/state/entities";
import { environmentProjects } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { environmentSession, sessionHasScope } from "~/state/session";
import { liveShellEnvironmentIdsAtom } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";

import {
  loadMediaThreads,
  sameMediaThreads,
  selectMediaThreads,
  type MediaEnvironmentAccess,
  type MediaItem,
} from "./mediaSource.logic.cn";

export type { MediaItem } from "./mediaSource.logic.cn";

const mediaThreadsAtom = Atom.make((get) => {
  const accessByEnvironment = new Map<EnvironmentId, MediaEnvironmentAccess>();
  for (const environmentId of get(liveShellEnvironmentIdsAtom)) {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthOrchestrationReadScope)) continue;
    const config = get(serverEnvironment.configValueAtom(environmentId));
    accessByEnvironment.set(environmentId, {
      canReadPaths: sessionHasScope(session, AuthFilesystemReadScope),
      homeDirectory: config?.homeDirectory,
      windowsDrivePaths: config?.environment.capabilities.windowsDrivePaths,
    });
  }
  return selectMediaThreads(
    get(environmentThreadShells.visibleThreadShellsAtom),
    get(environmentProjects.projectsAtom),
    accessByEnvironment,
  );
}).pipe(Atom.withEquality(sameMediaThreads));

const mediaSourceAtom = connectionAtomRuntime
  .atom((get) => {
    const threads = get(mediaThreadsAtom);
    const environmentIds = new Set(threads.map(({ threadRef }) => threadRef.environmentId));
    const connections = new Map(
      [...environmentIds].map((environmentId) => [
        environmentId,
        Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(environmentId))),
      ]),
    );
    return Effect.gen(function* () {
      const loader = yield* ThreadSnapshotLoader;
      const results = yield* loadMediaThreads(threads, ({ threadRef }) => {
        const prepared = connections.get(threadRef.environmentId);
        if (prepared == null) return Effect.fail("unavailable" as const);
        // 只取最近快照，不经过会话详情订阅、访问记录或缓存写入。
        return loader.load(prepared, threadRef.threadId, { deferTurns: false }).pipe(
          Effect.flatMap((result) => {
            if (result._tag === "unavailable") return Effect.fail("unavailable" as const);
            return Effect.succeed(result._tag === "present" ? result.snapshot.projection : null);
          }),
        );
      });
      return { ...results, threads };
    });
  })
  .pipe(Atom.setIdleTTL(0), Atom.withLabel("web-media-drawer-source"));

const EMPTY_ITEMS: readonly MediaItem[] = [];

export function useMediaSource(): {
  items: readonly MediaItem[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
} {
  const resolve = useMessages();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const threads = useAtomValue(mediaThreadsAtom);
  const result = useAtomValue(mediaSourceAtom);
  const refresh = useAtomRefresh(mediaSourceAtom);
  const batch = AsyncResult.getOrElse(result, () => null);
  const currentBatch = batch?.threads === threads ? batch : null;
  return {
    items: currentBatch?.items ?? EMPTY_ITEMS,
    loading: result.waiting || (!bootstrapped && threads.length === 0),
    error:
      AsyncResult.isFailure(result) || currentBatch?.failed
        ? resolve(msg("The environment request failed."))
        : null,
    refresh,
  };
}
