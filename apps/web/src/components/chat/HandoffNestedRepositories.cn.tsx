import { resolveDeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import { provideAtomRuntime } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { part, plural, useGT } from "gt-react";
import { use, useEffect, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { usePreparedConnection } from "~/state/session";
import { getFormattingLocale } from "../../i18n/runtime";
import { cn } from "../../lib/utils";
import { HiddenThreadContext } from "./backgroundThread";

const responseSchema = Schema.Struct({
  incomplete: Schema.optionalKey(Schema.Boolean),
  repositories: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      name: Schema.String,
      uncommitted: Schema.NullOr(Schema.Boolean),
      unpushed: Schema.NullOr(Schema.Boolean),
    }),
  ),
});
const decodeResponse = Schema.decodeUnknownOption(responseSchema);

type LookupResult = typeof responseSchema.Type | "unauthorized" | "unavailable";

async function readRepositories(
  prepared: Parameters<typeof resolveDeviceHubAccess>[0]["prepared"],
  threadId: ScopedThreadRef["threadId"],
  signal: AbortSignal,
): Promise<LookupResult> {
  const access = await Effect.runPromise(
    resolveDeviceHubAccess({ prepared, hubBasePath: "/api/cn" }).pipe(
      Effect.mapError((error) =>
        error._tag === "EnvironmentAuthInvalidError" ||
        error._tag === "EnvironmentScopeRequiredError" ||
        error._tag === "EnvironmentOperationForbiddenError" ||
        error._tag === "EnvironmentConnectApprovalPendingError" ||
        (error._tag === "RemoteEnvironmentAuthUndeclaredStatusError" &&
          (error.status === 401 || error.status === 403))
          ? "unauthorized"
          : "unavailable",
      ),
      provideAtomRuntime(appAtomRegistry, connectionAtomRuntime),
      Effect.timeout("10 seconds"),
      Effect.result,
    ),
    { signal },
  );
  if (access._tag === "Failure") {
    return access.failure === "unauthorized" ? "unauthorized" : "unavailable";
  }
  const url = new URL(`${access.success.httpBase}/thread-handoff/nested-repositories`);
  url.search = new URLSearchParams({ ...access.success.query, threadId }).toString();
  const response = await fetch(url, {
    credentials: access.success.credentials ? "include" : "omit",
    redirect: "error",
    signal,
  });
  if (response.status === 401 || response.status === 403) return "unauthorized";
  if (!response.ok) return "unavailable";
  const decoded = decodeResponse(await response.json());
  return decoded._tag === "Some" ? decoded.value : "unavailable";
}

export function HandoffNestedRepositories({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const hidden = use(HiddenThreadContext);
  const connection = usePreparedConnection(environmentId);
  const prepared = connection._tag === "Some" ? connection.value : null;
  const [loaded, setLoaded] = useState<{
    readonly environmentId: ScopedThreadRef["environmentId"];
    readonly threadId: ScopedThreadRef["threadId"];
    readonly result: LookupResult;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the source checkout once while this transfer prompt is visible
  useEffect(() => {
    if (hidden || prepared === null) return;
    const controller = new AbortController();
    void readRepositories(prepared, threadId, controller.signal)
      .catch(() => "unavailable" as const)
      .then((result) => {
        if (!controller.signal.aborted) setLoaded({ environmentId, threadId, result });
      });
    return () => controller.abort();
  }, [environmentId, hidden, prepared, threadId]);

  if (hidden) return null;
  const result =
    loaded?.environmentId === environmentId && loaded.threadId === threadId
      ? loaded.result
      : undefined;
  if (prepared === null || result === "unavailable") {
    return (
      <p className="text-muted-foreground text-xs">{gt`Could not check nested repositories.`}</p>
    );
  }
  if (result === "unauthorized") {
    return (
      <p className="text-muted-foreground text-xs">{gt`Could not authorize the nested repository check.`}</p>
    );
  }
  if (result === undefined) {
    return (
      <p
        role="status"
        className="text-muted-foreground text-xs"
      >{gt`Checking nested repositories…`}</p>
    );
  }
  const { repositories, incomplete } = result;
  if (repositories.length === 0 && !incomplete) return null;

  const changed = repositories.filter(
    (repo) => repo.uncommitted === true || repo.unpushed === true,
  );
  const unknown = repositories.filter(
    (repo) => repo.uncommitted === null || repo.unpushed === null,
  ).length;
  const names = new Map<string, number>();
  for (const repo of repositories) names.set(repo.name, (names.get(repo.name) ?? 0) + 1);
  const listed = changed
    .slice(0, 5)
    .map((repo) => (names.get(repo.name) === 1 ? repo.name : repo.path));
  const remaining = changed.length - listed.length;
  const shown = new Intl.ListFormat(getFormattingLocale()).format(
    remaining === 0 ? listed : [...listed, gt`${{ remaining }} more`],
  );
  const count = repositories.length;
  const changedCount = changed.length;
  return (
    <p
      className={cn(
        "text-xs wrap-anywhere",
        changedCount === 0 && !incomplete ? "text-muted-foreground" : "text-warning-foreground",
      )}
    >
      {count === 0
        ? null
        : gt`${plural(
            { count },
            {
              one: "One independent repository stays on the original machine.",
              other: part`${{ count }} independent repositories stay on the original machine.`,
            },
          )}`}
      {changedCount > 0 ? (
        <>
          {" "}
          {gt`${{ changedCount }} with uncommitted or unpushed changes: ${{ repositories: shown }}.`}
        </>
      ) : null}
      {unknown > 0 ? (
        <>
          {" "}
          {gt`Could not verify all changes in ${plural(
            { unknown },
            {
              one: "one repository",
              other: part`${{ unknown }} repositories`,
            },
          )}.`}
        </>
      ) : null}
      {incomplete ? <> {gt`The nested repository check did not finish.`}</> : null}
    </p>
  );
}
