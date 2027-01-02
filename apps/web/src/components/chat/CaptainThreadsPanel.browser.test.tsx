import { RegistryContext } from "@effect/atom-react";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
  type ThreadStructure,
} from "@t3tools/client-runtime/state/models";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { COMPANY_MARKER_TAG, ThreadTag } from "@t3tools/contracts/threadTags";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";

import "~/index.css";
import { environmentCatalog } from "~/connection/catalog";
import { environmentPresentations } from "~/state/presentation";
import { environmentSession } from "~/state/session";
import {
  captainRequestThreadsAtom,
  captainRequestsAtom,
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  threadFamilies,
} from "~/state/threads";

import { render } from "../../../test/render";
import { CaptainThreadsPanel } from "./CaptainThreadsPanel";

const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
const environmentId = EnvironmentId.make("captain-panel");
const otherEnvironmentId = EnvironmentId.make("other-environment");
const captainId = ThreadId.make("captain");
const captainRef = scopeThreadRef(environmentId, captainId);
const codex = ProviderInstanceId.make("codex");
function shell(id: ThreadId, title: string, overrides?: Partial<OrchestrationV2ThreadShell>) {
  return {
    id,
    projectId: ProjectId.make("panel-project"),
    title,
    providerInstanceId: codex,
    modelSelection: { instanceId: codex, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  } satisfies OrchestrationV2ThreadShell;
}

const owner = presentThreadShell(
  environmentId,
  shell(captainId, "Release captain", { captain: { promotedAt: DateTime.formatIso(at) } }),
);
const tag = ThreadTag.make(researchTagFor(captainId));
const direct = {
  rootThreadId: captainId,
  parentThreadId: captainId,
  relationshipToParent: "subagent",
} as const;

async function renderPanel(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  managed: ReadonlyArray<OrchestrationV2ThreadShell> = [],
  history: readonly OrchestrationV2Subagent[] = [],
  familyRead: "settled" | "pending" | "failed" = "settled",
) {
  const rows = [owner, ...threads];
  const projection: ThreadStructure = {
    thread: owner.source,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: history,
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
  };
  const family =
    familyRead === "settled"
      ? AsyncResult.success({ snapshotSequence: 1, threads: [] })
      : familyRead === "failed"
        ? AsyncResult.failure(Cause.fail(new Error("Family read unavailable")))
        : AsyncResult.initial(true);
  const options = { skipInitialRun: true };
  const environments = [environmentId, otherEnvironmentId];
  const registry = AtomRegistry.make({
    defaultIdleTTL: 60_000,
    initialValues: [
      [
        environmentCatalog.catalogAtom,
        AsyncResult.success({
          isReady: true,
          entries: new Map(
            environments.map((id) => [
              id,
              {
                target: PrimaryConnectionTarget.make({
                  environmentId: id,
                  label: id,
                  httpBaseUrl: window.location.origin,
                  wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
                }),
                profile: Option.none(),
                enabled: true,
              },
            ]),
          ),
        }),
        options,
      ],
      ...environments.flatMap((id) => [
        [environmentPresentations.connectionPhaseAtom(id), "connected", options] as const,
        [
          threadEnvironment.snapshotAtom(id),
          {
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: [],
            threads: rows
              .filter((row) => row.environmentId === id && row.archivedAt === null)
              .map((row) => row.source),
            archivedThreads: [],
          },
          options,
        ] as const,
      ]),
      [environmentThreadShells.descendantSubagentsAtom(captainRef), managed, options],
      [environmentThreadShells.excludedSubagentIdsAtom(captainRef), null, options],
      [
        environmentThreadDetails.quietThreadAtom(captainRef),
        { environmentId, projection },
        options,
      ],
      [threadFamilies.familyAtom(environmentId, captainId), family, options],
      [captainRequestsAtom(captainRef), [], options],
      [captainRequestThreadsAtom(captainRef), [], options],
      [
        environmentSession.sessionStateAtom(environmentId),
        AsyncResult.success({ authenticated: true, scopes: [AuthOrchestrationOperateScope] }),
        options,
      ],
    ],
  });
  const root = createRootRoute({ component: Outlet });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <CaptainThreadsPanel threadRef={captainRef} />,
  });
  const target = createRoute({
    getParentRoute: () => root,
    path: "/$environmentId/$threadId",
    component: () => {
      const { environmentId, threadId } = target.useParams();
      return (
        <p>
          {environmentId}/{threadId}
        </p>
      );
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([home, target]),
    history: createMemoryHistory(),
    disableGlobalCatchBoundary: true,
  });
  // Use the real thread route for the attachment click.
  return render(
    <RegistryContext.Provider value={registry}>
      <RouterProvider router={router} />
    </RegistryContext.Provider>,
    { router: false },
  );
}

it("shows directly attached manual mounts separately inside a captain panel without affecting captain actions", async () => {
  const run = RunId.make("check-notes-run");
  const mount = shell(ThreadId.make("notes"), "Manual notes check", {
    tags: [tag, ThreadTag.make(COMPANY_MARKER_TAG)],
    status: "running",
    activeRunId: run,
    latestRunId: run,
    activityRunStatus: "running",
  });
  const background = shell(ThreadId.make("logs"), "Manual log watch", {
    tags: [tag],
    pendingBackgroundTasks: [{ kind: "command", taskId: "manual-bg" }],
  });
  const archived = shell(ThreadId.make("archived"), "Archived mount", {
    tags: [tag],
    archivedAt: at,
  });
  const delegate = shell(ThreadId.make("delegate"), "Delegated worker", {
    lineage: direct,
    createdBy: "agent",
    creationSource: "mcp",
    status: "completed",
  });
  const takeover = shell(ThreadId.make("takeover"), "Stale tagged delegate", {
    lineage: direct,
    tags: [tag, ThreadTag.make(COMPANY_MARKER_TAG)],
    status: "completed",
  });

  await using screen = await renderPanel(
    [mount, background, archived, delegate, takeover].map((child) =>
      presentThreadShell(environmentId, child),
    ),
    [delegate, takeover],
  );

  const panel = screen.getByTestId("captain-threads");
  const mounted = panel.getByTestId("mounted-children");
  await expect.element(mounted.getByRole("heading", { name: "Directly attached" })).toBeVisible();
  await expect.element(mounted.getByText(/You direct these threads/)).not.toBeInTheDocument();
  await expect
    .element(
      mounted.getByText(
        "Manual mounts stay under your control. Captain stop, remove, and delete actions do not affect them.",
      ),
    )
    .toBeVisible();
  await expect.element(mounted.getByText(mount.title, { exact: true })).toBeVisible();
  await expect
    .element(
      mounted.getByText("Running · Background task details are unavailable during this turn.", {
        exact: true,
      }),
    )
    .toBeVisible();
  await expect.element(mounted.getByText(background.title, { exact: true })).toBeVisible();
  await expect.element(mounted.getByText("Visible background tasks: 1")).toBeVisible();
  await expect.element(mounted.getByText(archived.title)).not.toBeInTheDocument();
  await expect.element(mounted.getByText(takeover.title)).not.toBeInTheDocument();
  await expect
    .element(mounted.getByRole("img", { name: "Company data protection is on" }))
    .toBeVisible();

  await expect.element(panel.getByRole("heading", { name: "Managed by captain" })).toBeVisible();
  await expect.element(panel.getByText("2 threads", { exact: true })).toBeVisible();
  await expect.element(panel.getByText(/The parent agent directs this work/)).toBeVisible();
  await expect.element(panel.getByText(delegate.title, { exact: true })).toBeVisible();
  await expect.element(panel.getByText(takeover.title, { exact: true })).toBeVisible();
  expect(panel.getByText(takeover.title, { exact: true }).elements()).toHaveLength(1);
  expect(panel.getByText(mount.title, { exact: true }).elements()).toHaveLength(1);
  expect(panel.getByRole("img", { name: "Company data protection is on" }).elements()).toHaveLength(
    2,
  );
  await expect
    .element(panel.getByRole("button", { name: "Stop the captain and its threads" }))
    .not.toBeInTheDocument();

  const openMount = mounted.getByRole("button", { name: mount.title, exact: true });
  await userEvent.click(openMount, { button: "right" });
  await expect
    .element(page.getByRole("menuitem", { name: /Remove from captain|Delete/i }))
    .not.toBeInTheDocument();
  await userEvent.click(openMount);
  await expect.element(screen.getByText(`${environmentId}/${mount.id}`)).toBeVisible();
});

it("names the stop control when a managed thread is active", async () => {
  const run = RunId.make("live-delegate-run");
  const delegate = shell(ThreadId.make("live-delegate"), "Working delegate", {
    lineage: direct,
    status: "running",
    latestRunId: run,
    activeRunId: run,
  });
  await using screen = await renderPanel([presentThreadShell(environmentId, delegate)], [delegate]);
  await expect
    .element(screen.getByRole("button", { name: "Stop the captain and its threads", exact: true }))
    .toBeVisible();
});

it("explains management transfer versus direct attachment in an empty captain panel", async () => {
  await using screen = await renderPanel([]);
  const panel = screen.getByTestId("captain-threads");
  await expect.element(panel.getByText("Directly attached")).toBeVisible();
  await expect.element(panel.getByText("No visible attached threads.")).toBeVisible();
  await expect.element(panel.getByRole("heading", { name: "Managed by captain" })).toBeVisible();
  await expect.element(panel.getByText("0 threads", { exact: true })).toBeVisible();
  await expect.element(panel.getByText(/To hand it one of yours, drag the thread/)).toBeVisible();
});

function oldDelegation(
  childThreadId: ThreadId | null,
  title: string,
  status: OrchestrationV2Subagent["status"],
): OrchestrationV2Subagent {
  return {
    id: NodeId.make("old-delegation"),
    threadId: captainId,
    runId: null,
    parentNodeId: NodeId.make("captain-root"),
    origin: "app_owned",
    createdBy: "user",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: codex,
    providerThreadId: null,
    childThreadId,
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status,
    result: null,
    startedAt: at,
    completedAt: status === "running" ? null : at,
    updatedAt: at,
  };
}

it.each([
  ["pending", "running"],
  ["failed", "cancelled"],
] as const)(
  "uses the mounted shell when family read is %s and an old task is %s",
  async (read, status) => {
    const mounted = shell(ThreadId.make("returned-worker"), "Returned and attached", {
      tags: [tag],
    });
    const oldTitle = "Previously owned worker";
    await using screen = await renderPanel(
      [presentThreadShell(environmentId, mounted)],
      [],
      [oldDelegation(mounted.id, oldTitle, status)],
      read,
    );
    const panel = screen.getByTestId("captain-threads");
    const attachButton = panel
      .getByTestId("mounted-children")
      .getByRole("button", { name: mounted.title });
    await expect.element(attachButton).toBeVisible();
    await expect.element(panel.getByText("0 threads", { exact: true })).toBeVisible();
    await expect.element(panel.getByText(oldTitle)).not.toBeInTheDocument();
    await expect
      .element(panel.getByRole("button", { name: "Stop the captain and its threads" }))
      .not.toBeInTheDocument();
    await userEvent.click(attachButton, { button: "right" });
    await expect
      .element(page.getByRole("menuitem", { name: /Remove from captain|Stop|Delete/ }))
      .not.toBeInTheDocument();
    await userEvent.click(attachButton);
    await expect.element(screen.getByText(`${environmentId}/${mounted.id}`)).toBeVisible();
  },
);

it("keeps cross-environment threads with the same research tag out of directly attached mounts", async () => {
  const id = ThreadId.make("matching-id-across-envs");
  const local = presentThreadShell(environmentId, shell(id, "Local mount", { tags: [tag] }));
  const remote = presentThreadShell(
    otherEnvironmentId,
    shell(id, "Other environment mount", { tags: [tag] }),
  );
  await using screen = await renderPanel(
    [local, remote],
    [],
    [
      {
        ...oldDelegation(null, remote.title, "completed"),
        remoteChild: {
          environmentId: otherEnvironmentId,
          threadId: id,
          label: "Other environment",
        },
      },
    ],
  );
  const mounted = screen.getByTestId("mounted-children");
  await expect.element(mounted.getByText(local.title, { exact: true })).toBeVisible();
  await expect.element(mounted.getByText(remote.title)).not.toBeInTheDocument();
  await expect.element(screen.getByText(remote.title)).toBeVisible();
});
