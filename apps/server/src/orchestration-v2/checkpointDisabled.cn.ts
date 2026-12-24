// oxlint-disable effecttsgo/node-builtin-import -- read t3.json without adding an Effect FileSystem layer dependency.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as Effect from "effect/Effect";

/** Returns whether `cwd/t3.json` sets `disableCheckpoints: true`; never fails. */
export const isCheckpointsDisabledCn = (cwd: string | null | undefined): Effect.Effect<boolean> => {
  if (typeof cwd !== "string" || cwd.length === 0) return Effect.succeed(false);
  return Effect.tryPromise({
    try: () => NodeFSP.readFile(NodePath.join(cwd, T3_PROJECT_FILE_NAME), "utf8"),
    catch: () => null,
  }).pipe(
    Effect.map((contents) => parseT3ProjectFile(contents)?.disableCheckpoints === true),
    Effect.orElseSucceed(() => false),
  );
};
