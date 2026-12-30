import { resolveDeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { part, plural, useGT } from "gt-react";
import { use, useEffect, useState } from "react";

import { usePreparedConnection } from "~/state/session";
import { getFormattingLocale } from "../../i18n/runtime";
import { cn } from "../../lib/utils";
import { HiddenThreadContext } from "./backgroundThread";

const responseSchema = Schema.Struct({
  repositories: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      name: Schema.String,
      uncommitted: Schema.NullOr(Schema.Boolean),
      unpushed: Schema.NullOr(Schema.Boolean),
    }),
  ),
});
type Repository = (typeof responseSchema.Type)["repositories"][number];
const decodeResponse = Schema.decodeUnknownOption(responseSchema);

async function readRepositories(
  prepared: Parameters<typeof resolveDeviceHubAccess>[0]["prepared"],
  threadId: ScopedThreadRef["threadId"],
  signal: AbortSignal,
): Promise<ReadonlyArray<Repository> | null> {
  const access = await Effect.runPromise(
    resolveDeviceHubAccess({ prepared, hubBasePath: "/api/cn" }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.timeout("10 seconds"),
    ),
    { signal },
  );
  const url = new URL(`${access.httpBase}/thread-handoff/nested-repositories`);
  url.search = new URLSearchParams({ ...access.query, threadId }).toString();
  const response = await fetch(url, {
    credentials: access.credentials ? "include" : "same-origin",
    signal,
  });
  if (!response.ok) return null;
  const decoded = decodeResponse(await response.json());
  return decoded._tag === "Some" ? decoded.value.repositories : null;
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
    readonly repositories: ReadonlyArray<Repository> | null;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the source checkout once while this transfer prompt is visible
  useEffect(() => {
    if (hidden || prepared === null) return;
    const controller = new AbortController();
    void readRepositories(prepared, threadId, controller.signal)
      .catch(() => null)
      .then((repositories) => {
        if (!controller.signal.aborted) setLoaded({ environmentId, threadId, repositories });
      });
    return () => controller.abort();
  }, [environmentId, hidden, prepared, threadId]);

  if (hidden) return null;
  const repositories =
    loaded?.environmentId === environmentId && loaded.threadId === threadId
      ? loaded.repositories
      : undefined;
  if (prepared === null || repositories === null) {
    return (
      <p className="text-muted-foreground text-xs">{gt`Could not check nested repositories.`}</p>
    );
  }
  if (repositories === undefined || repositories.length === 0) return null;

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
        changedCount === 0 ? "text-muted-foreground" : "text-warning-foreground",
      )}
    >
      {gt`${plural(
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
    </p>
  );
}
