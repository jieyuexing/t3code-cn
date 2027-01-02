await vi.hoisted(() => import("../../../test/connectedEnvironment.cn"));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useRightPanelStore } from "~/rightPanelStore";
import { environmentThreadShells } from "~/state/threads";

import {
  answerRpc,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

it("opens a captain with only a manual attachment through Thread details", async () => {
  const captain = threadWithHistory("captain-manual-only", 1);
  const mount = {
    ...threadWithHistory("captain-manual-attachment", 1),
    title: "Manually attached notes",
    tags: [ThreadTag.make(researchTagFor(captain.id))],
  };
  const now = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const instanceId = ProviderInstanceId.make(CODEX_PROVIDER.instanceId);
  const modelSelection = { instanceId, model: "gpt-5.4" };
  const shells = [captain, mount].map(
    (thread) =>
      ({
        id: thread.id,
        projectId: PROJECT_ID,
        title: thread.title,
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        activeProviderThreadId: null,
        ...(thread === mount
          ? { tags: mount.tags }
          : { captain: { promotedAt: DateTime.formatIso(now) } }),
        lineage: { rootThreadId: thread.id, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        latestRunId: thread.runs[0]!.id,
        activeRunId: null,
        status: "completed",
        pendingRuntimeRequest: null,
        latestVisibleMessage: null,
        latestUserMessageAt: now,
        hasActionableProposedPlan: false,
        itemCount: thread.items.length,
        visibleItemCount: thread.items.length,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        deletedAt: null,
      }) as const satisfies OrchestrationV2ThreadShell,
  );

  using _environment = installFakeEnvironment([captain, mount]);
  using _shell = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
    Stream.concat(
      Stream.make(
        {
          kind: "snapshot",
          snapshot: {
            schemaVersion: 1,
            snapshotSequence: 500,
            projects: [
              {
                id: PROJECT_ID,
                title: "Render",
                workspaceRoot: "/workspace/render",
                repositoryIdentity: null,
                defaultModelSelection: modelSelection,
                scripts: [],
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                deletedAt: null,
              },
            ],
            threads: shells,
            archivedThreads: [],
          },
        },
        { kind: "synchronized" },
      ),
      Stream.never,
    ),
  );
  using _family = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, () =>
    Effect.succeed({ snapshotSequence: 500, threads: shells }),
  );

  const ref = scopeThreadRef(ENVIRONMENT_ID, captain.id);
  useRightPanelStore.getState().setThreadPanelOpen(ref, "inline", false);
  useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", false);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${captain.id}`);
  await expect.element(page.getByText(`${captain.id}: question 0`)).toBeVisible();
  expect(appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref))?.captain).toEqual({
    promotedAt: DateTime.formatIso(now),
  });
  const toggleDetails = page.getByRole("button", { name: "Thread details" });
  await expect.element(toggleDetails).toHaveAttribute("aria-pressed", "false");
  await toggleDetails.click();
  await expect.element(toggleDetails).toHaveAttribute("aria-pressed", "true");
  const panel = page.getByTestId("captain-threads");
  await expect.element(panel.getByRole("heading", { name: "Managed by captain" })).toBeVisible();
  await expect.element(panel.getByText("0 threads", { exact: true })).toBeVisible();
  await expect.element(panel.getByRole("heading", { name: "Directly attached" })).toBeVisible();
  const attachment = panel.getByRole("button", { name: mount.title, exact: true });
  await expect.element(attachment).toBeVisible();
  await expect
    .element(panel.getByRole("button", { name: "Stop the captain and its threads" }))
    .not.toBeInTheDocument();

  await attachment.click();
  await expect.element(page.getByText(`Answer 0 for ${mount.id}.`)).toBeVisible();
  expect(dispatchedCommands().map((command) => command.type)).not.toContain(
    "thread.captain.assign",
  );
});
