// fork：查片段所属的会话还在不在。手机上看不见的会话可能只是归档了，只有电脑分得清。
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { awaitAtomResult } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { readThreadShell } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";

/** 电脑没答复，或手机上已没有这台电脑时返回 null。 */
export async function liveCameraThreadExists(threadKey: string): Promise<boolean | null> {
  const thread = parseScopedThreadKey(threadKey);
  const { entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (thread === null || !entries.has(thread.environmentId)) return null;
  if (readThreadShell(thread) !== null) return true;
  const { environmentId, threadId } = thread;
  return Effect.runPromise(
    awaitAtomResult(
      appAtomRegistry,
      orchestrationEnvironment.threadLinkMetadata({
        environmentId,
        input: { threadIds: [threadId] },
      }),
      { refresh: true },
    ).pipe(
      Effect.timeout("10 seconds"),
      Effect.map((threads) => threads[threadId] !== undefined),
      Effect.orElseSucceed(() => null),
    ),
  );
}
