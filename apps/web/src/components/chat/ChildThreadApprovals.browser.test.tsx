import { RegistryContext } from "@effect/atom-react";
import type { CaptainRequest } from "@t3tools/client-runtime/state/captain";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  readOnlyDelegatedPendingItems,
  type PendingThreadRequests,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { COMPANY_MARKER_TAG, researchTagFor } from "@t3tools/contracts/threadTags";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { use } from "react";

import { act, render } from "../../../test/render";

const v2Now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const baseShell = (id: ThreadId): OrchestrationV2ThreadShell => ({
  id,
  projectId: ProjectId.make("project-v2"),
  title: String(id),
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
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
  createdAt: v2Now,
  updatedAt: v2Now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const state = vi.hoisted(() => ({
  respond: vi.fn(),
  respondUserInput: vi.fn(),
  dismissUserInput: vi.fn(),
  childInputsAtom: null as unknown,
  captainRequestsAtom: null as unknown,
  shownCaptainRequestAtom: null as unknown,
  readOnlyCaptainPendingItemsAtom: null as unknown,
  ownerShellAtom: null as unknown,
  pendingAtomByKey: new Map<string, unknown>(),
  defaultPendingAtom: null as unknown,
}));

vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly kind?: string }) =>
    cmd?.kind === "input"
      ? state.respondUserInput
      : cmd?.kind === "dismiss"
        ? state.dismissUserInput
        : state.respond,
}));
vi.mock("../../state/threads", () => ({
  captainRequestsAtom: () => state.captainRequestsAtom,
  shownCaptainRequestAtom: () => state.shownCaptainRequestAtom,
  readOnlyCaptainPendingItemsAtom: () => state.readOnlyCaptainPendingItemsAtom,
  environmentThreadShells: {
    childPendingThreadsAtom: () => state.childInputsAtom,
    threadShellsAtom: Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]),
    visibleThreadShellsAtom: Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]),
    threadShellAtom: () => state.ownerShellAtom,
  },
  environmentThreadDetails: {
    pendingRequestsAtom: (ref: { environmentId: string; threadId: string }) =>
      state.pendingAtomByKey.get(`${ref.environmentId}\u0000${ref.threadId}`) ??
      state.defaultPendingAtom,
  },
  threadEnvironment: {
    respondToApproval: { kind: "approval" },
    respondToUserInput: { kind: "input" },
    dismissUserInput: { kind: "dismiss" },
  },
}));

import { environmentThreadShells } from "../../state/threads";
import { ChildThreadApprovals } from "./ChildThreadApprovals";
import { CaptainRequests } from "./CaptainRequests";
import { BackgroundThreadContext } from "./backgroundThread";

function makeShell(
  environmentId: EnvironmentId,
  id: ThreadId,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
) {
  return presentThreadShell(environmentId, {
    ...baseShell(id),
    ...overrides,
  });
}

function setShells(
  registry: AtomRegistry.AtomRegistry,
  allShells: ReadonlyArray<EnvironmentThreadShell>,
  visibleShells: ReadonlyArray<EnvironmentThreadShell> = allShells,
) {
  registry.set(
    environmentThreadShells.threadShellsAtom as unknown as Atom.Writable<
      ReadonlyArray<EnvironmentThreadShell>
    >,
    allShells,
  );
  registry.set(
    environmentThreadShells.visibleThreadShellsAtom as unknown as Atom.Writable<
      ReadonlyArray<EnvironmentThreadShell>
    >,
    visibleShells,
  );
}

function makeRegistry(allShells: ReadonlyArray<EnvironmentThreadShell>) {
  const registry = AtomRegistry.make();
  setShells(registry, allShells);
  return registry;
}

function resetAtoms() {
  state.respond.mockReset();
  state.respondUserInput.mockReset();
  state.dismissUserInput.mockReset();
  state.pendingAtomByKey.clear();
  state.defaultPendingAtom = Atom.make<PendingThreadRequests | null>(null);
  state.ownerShellAtom = Atom.make<EnvironmentThreadShell | null>(null);
  state.childInputsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
}

it("shows a failed decision and clears the error when the user retries", async () => {
  resetAtoms();
  state.respond
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Child environment offline"))))
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  const env = EnvironmentId.make("child-env");
  const ownerId = ThreadId.make("owner");
  const childId = ThreadId.make("child");
  const owner = makeShell(env, ownerId);
  const child = makeShell(env, childId, {
    title: "Compile task",
    lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("approval"),
      kind: "command",
      createdAt: v2Now,
    },
  });
  state.ownerShellAtom = Atom.make<EnvironmentThreadShell | null>(owner);
  state.childInputsAtom = Atom.make([child]);
  state.pendingAtomByKey.set(
    `${env}\u0000${childId}`,
    Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: RuntimeRequestId.make("approval"),
          requestKind: "command",
          detail: "Run compiler",
          createdAt: "2026-11-01T00:00:00.000Z",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    }),
  );

  const registry = makeRegistry([owner, child]);
  try {
    await using screen = await render(
      <RegistryContext value={registry}>
        <ChildThreadApprovals
          threadRef={{ environmentId: env, threadId: ownerId }}
          onOpenThread={() => {}}
        />
      </RegistryContext>,
    );
    await screen.getByRole("button", { name: "Approve", exact: true }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Child environment offline");
    await screen.getByRole("button", { name: "Approve", exact: true }).click();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  } finally {
    registry.dispose();
  }
});

it("keeps approval errors and in-flight state on the request that was submitted", async () => {
  resetAtoms();
  let finish!: (result: AsyncResult.AsyncResult<void, never>) => void;
  state.respond
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Approval A failed"))))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  const env = EnvironmentId.make("approval-env");
  const ownerId = ThreadId.make("owner");
  const owner = makeShell(env, ownerId);
  const workers = ["A", "B"].map((name) => {
    const requestId = RuntimeRequestId.make(`approval-${name}`);
    const child = makeShell(env, ThreadId.make(`worker-${name}`), {
      lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
      pendingRuntimeRequest: { id: requestId, kind: "command", createdAt: v2Now },
    });
    state.pendingAtomByKey.set(
      `${env}\u0000${child.id}`,
      Atom.make<PendingThreadRequests | null>({
        approvals: [
          {
            requestId,
            requestKind: "command",
            detail: `Compile ${name}`,
            createdAt: DateTime.formatIso(v2Now),
            responseCapability: "live",
          },
        ],
        userInputs: [],
      }),
    );
    return child;
  });
  state.ownerShellAtom = Atom.make<EnvironmentThreadShell | null>(owner);
  state.childInputsAtom = Atom.make(workers);
  const registry = makeRegistry([owner, ...workers]);
  try {
    await using screen = await render(
      <RegistryContext value={registry}>
        <ChildThreadApprovals
          threadRef={{ environmentId: env, threadId: ownerId }}
          onOpenThread={() => {}}
        />
      </RegistryContext>,
    );
    const approve = screen.getByRole("button", { name: "Approve", exact: true });
    const previous = screen.getByRole("button", { name: "Previous request" });
    const next = screen.getByRole("button", { name: "Next request" });

    await approve.click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Approval A failed");
    await next.click();
    await expect.element(screen.getByText("Compile B")).toBeInTheDocument();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

    await previous.click();
    await approve.click();
    await expect.element(approve).toBeDisabled();
    await next.click();
    await expect.element(approve).toBeEnabled();
    await approve.click();
    expect(state.respond).toHaveBeenLastCalledWith({
      environmentId: env,
      input: { threadId: workers[1]!.id, requestId: "approval-B", decision: "accept" },
    });
    await act(() => finish(AsyncResult.success(undefined)));
  } finally {
    registry.dispose();
  }
});

it("switches between delegated and mounted items, keeps mounted jump-only, and suppresses company details", async () => {
  resetAtoms();
  const env = EnvironmentId.make("env-main");
  const ownerId = ThreadId.make("owner");
  const delegatedId = ThreadId.make("delegated-task");
  const mountedId = ThreadId.make("mounted-plan");
  const companyId = ThreadId.make("company-secret");
  const owner = makeShell(env, ownerId);
  const delegated = makeShell(env, delegatedId, {
    title: "Build runner",
    lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("req-del"),
      kind: "command",
      createdAt: v2Now,
    },
  });
  const mounted = makeShell(env, mountedId, {
    title: "Research plan",
    tags: [researchTagFor(ownerId)],
    hasActionableProposedPlan: true,
  });
  const company = makeShell(env, companyId, {
    title: "Restricted task",
    tags: [researchTagFor(ownerId), COMPANY_MARKER_TAG],
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("req-secret"),
      kind: "command",
      createdAt: v2Now,
    },
  });
  state.ownerShellAtom = Atom.make<EnvironmentThreadShell | null>(owner);
  state.childInputsAtom = Atom.make([delegated]);
  state.pendingAtomByKey.set(
    `${env}\u0000${delegatedId}`,
    Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: RuntimeRequestId.make("req-del"),
          requestKind: "command",
          detail: "echo ok",
          createdAt: "2026-11-01T00:00:00.000Z",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    }),
  );
  state.pendingAtomByKey.set(
    `${env}\u0000${companyId}`,
    Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: RuntimeRequestId.make("req-secret"),
          requestKind: "command",
          detail: "TOP_SECRET_TOKEN=xyz",
          createdAt: "2026-11-01T00:00:00.000Z",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    }),
  );

  const opened: Array<[string, string | undefined]> = [];
  const registry = makeRegistry([owner, delegated, mounted, company]);
  try {
    await using screen = await render(
      <RegistryContext value={registry}>
        <ChildThreadApprovals
          threadRef={{ environmentId: env, threadId: ownerId }}
          onOpenThread={(threadId, environmentId) => opened.push([threadId, environmentId])}
        />
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Delegated agents")).toBeInTheDocument();
    await expect.element(screen.getByText("1 of 3")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Approve", exact: true }))
      .toBeInTheDocument();

    await screen.getByRole("button", { name: "Next request" }).click();
    await expect.element(screen.getByText("Directly attached")).toBeInTheDocument();
    await expect.element(screen.getByText("2 of 3")).toBeInTheDocument();
    await expect.element(screen.getByText("Plan ready for review")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Approve", exact: true }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Open thread" }).click();
    expect(opened).toEqual([[mountedId, env]]);

    await screen.getByRole("button", { name: "Next request" }).click();
    await expect.element(screen.getByText("3 of 3")).toBeInTheDocument();
    await expect.element(screen.getByText("Company data protection is on")).toBeInTheDocument();
    await expect.element(screen.getByText("Restricted task")).not.toBeInTheDocument();
    await expect.element(screen.getByText("TOP_SECRET_TOKEN=xyz")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Approve", exact: true }))
      .not.toBeInTheDocument();
  } finally {
    registry.dispose();
  }
});

it("returns to a native Captain approval when its selected mount is detached", async () => {
  resetAtoms();
  const env = EnvironmentId.make("captain-env");
  const ownerId = ThreadId.make("captain");
  const ownerRef = { environmentId: env, threadId: ownerId };
  const owner = makeShell(env, ownerId);
  const worker = makeShell(env, ThreadId.make("worker"), { title: "Captain worker" });
  const mountId = ThreadId.make("captain-mount");
  const mount = {
    ...makeShell(env, mountId, {
      title: "Mounted plan",
      tags: [researchTagFor(ownerId)],
      hasActionableProposedPlan: true,
    }),
    pendingSubagentRequest: "approval" as const,
  };
  const approval: CaptainRequest = {
    kind: "approval",
    key: "captain-approval",
    thread: worker,
    approval: {
      requestId: RuntimeRequestId.make("captain-approval"),
      requestKind: "command",
      createdAt: DateTime.formatIso(v2Now),
      responseCapability: "live",
      detail: "echo native",
    },
  };
  const captainRequests = Atom.make<ReadonlyArray<CaptainRequest>>([approval]);
  const shown = Atom.make<{ request: CaptainRequest | undefined; folded: boolean }>({
    request: approval,
    folded: false,
  });
  const readOnly = Atom.make<ReturnType<typeof readOnlyDelegatedPendingItems>>([]);
  state.captainRequestsAtom = captainRequests;
  state.shownCaptainRequestAtom = shown;
  state.readOnlyCaptainPendingItemsAtom = readOnly;
  const registry = makeRegistry([owner, worker, mount]);
  const openThread = vi.fn<(ref: ScopedThreadRef) => void>();
  const askCaptain = vi.fn();
  try {
    await using screen = await render(
      <RegistryContext value={registry}>
        <CaptainRequests
          threadRef={ownerRef}
          onOpenThread={openThread}
          onAskCaptain={askCaptain}
          quietKeys={false}
        />
      </RegistryContext>,
    );

    const approve = screen.getByRole("button", { name: "Approve", exact: true });
    await expect.element(approve).toBeInTheDocument();
    await screen.getByRole("button", { name: "Next request" }).click();
    await expect.element(screen.getByText("Mounted plan")).toBeInTheDocument();
    await expect.element(screen.getByText("Waiting for approval")).toBeInTheDocument();
    await screen.getByRole("button", { name: "Next request" }).click();
    await expect.element(screen.getByText("Plan ready for review")).toBeInTheDocument();
    await expect.element(approve).not.toBeInTheDocument();
    await expect
      .element(screen.getByText(/Ask the captain to pick it up again/))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Open thread" }).click();
    expect(openThread).toHaveBeenCalledWith({ environmentId: env, threadId: mountId });
    expect(askCaptain).not.toHaveBeenCalled();
    expect(state.respond).not.toHaveBeenCalled();

    await act(() =>
      setShells(registry, [
        owner,
        worker,
        makeShell(env, mountId, { hasActionableProposedPlan: true }),
      ]),
    );
    await expect.element(approve).toBeInTheDocument();
    await expect.element(screen.getByText("Mounted plan")).not.toBeInTheDocument();

    const protectedWorker = makeShell(env, worker.id, {
      title: worker.title,
      tags: [COMPANY_MARKER_TAG],
      pendingRuntimeRequest: { id: approval.approval.requestId, kind: "command", createdAt: v2Now },
    });
    await act(() => {
      registry.set(captainRequests, []);
      registry.set(shown, { request: undefined, folded: false });
      registry.set(readOnly, readOnlyDelegatedPendingItems(protectedWorker, owner));
    });
    await expect.element(screen.getByText("Company data protection is on")).toBeInTheDocument();
    await expect.element(screen.getByText("Captain worker")).not.toBeInTheDocument();
    await expect.element(screen.getByText("echo native")).not.toBeInTheDocument();
    await expect.element(approve).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Open thread" }).click();
    expect(openThread).toHaveBeenLastCalledWith({ environmentId: env, threadId: worker.id });
  } finally {
    registry.dispose();
  }
});

it("folds child pending cards by default when the owner itself has a blocking request", async () => {
  resetAtoms();
  const env = EnvironmentId.make("env-own");
  const ownerId = ThreadId.make("owner");
  const childId = ThreadId.make("child");
  const owner = makeShell(env, ownerId, {
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("own-approval"),
      kind: "command",
      createdAt: v2Now,
    },
  });
  const child = makeShell(env, childId, {
    title: "Child task",
    lineage: { rootThreadId: ownerId, parentThreadId: ownerId, relationshipToParent: "subagent" },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("child-approval"),
      kind: "command",
      createdAt: v2Now,
    },
  });
  state.ownerShellAtom = Atom.make<EnvironmentThreadShell | null>(owner);
  state.childInputsAtom = Atom.make([child]);
  state.pendingAtomByKey.set(
    `${env}\u0000${ownerId}`,
    Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: RuntimeRequestId.make("own-approval"),
          requestKind: "command",
          detail: "Own command",
          createdAt: "2026-11-01T00:00:00.000Z",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    }),
  );
  state.pendingAtomByKey.set(
    `${env}\u0000${childId}`,
    Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: RuntimeRequestId.make("child-approval"),
          requestKind: "command",
          detail: "Child command",
          createdAt: "2026-11-01T00:00:00.000Z",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    }),
  );

  function Probe() {
    return <span>{String(use(BackgroundThreadContext))}</span>;
  }

  const registry = makeRegistry([owner, child]);
  try {
    await using screen = await render(
      <RegistryContext value={registry}>
        <Probe />
        <ChildThreadApprovals
          threadRef={{ environmentId: env, threadId: ownerId }}
          onOpenThread={() => {}}
        />
      </RegistryContext>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Show the request" }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Approve", exact: true }))
      .not.toBeInTheDocument();
  } finally {
    registry.dispose();
  }
});
