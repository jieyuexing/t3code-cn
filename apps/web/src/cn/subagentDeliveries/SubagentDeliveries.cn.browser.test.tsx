import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { SubagentDeliveries } from "./SubagentDeliveries.cn";

const parent = {
  environmentId: EnvironmentId.make("delivery-env"),
  threadId: ThreadId.make("parent"),
};
const childId = ThreadId.make("child");
const provider = ProviderInstanceId.make("codex");
const time = (millis: number) => DateTime.makeUnsafe(millis);
const result =
  "新增派发前检查。 [验证报告](https://example.test/actions/runs/56) 提交 e608182。" +
  " 文件 /workspace/t3code/apps/web/src/components/chat/subagentDeliveriesVerification.ts。" +
  " <img src=x onerror=alert(1)>";

function rows(
  status: "completed" | "running" = "completed",
  version: number | null = 1,
  owner = parent.threadId,
): readonly ThreadSubagentOverviewRow[] {
  const completed = version === null ? null : time(version * 2_000);
  const runId = version === null ? null : RunId.make(`child-run-${version}`);
  const task: OrchestrationV2Subagent = {
    id: NodeId.make("delivery-task"),
    runId: RunId.make("parent-run"),
    threadId: owner,
    parentNodeId: NodeId.make("parent-node"),
    origin: version === null ? "provider_native" : "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: provider,
    providerThreadId: null,
    childThreadId: childId,
    nativeTaskRef: null,
    prompt: "",
    title: null,
    model: null,
    status,
    result: version === 2 ? "补上重跑后的检查记录 report.md。" : result,
    startedAt: time(1_000),
    completedAt: completed,
    updatedAt: completed ?? time(2_000),
  };
  const shell: OrchestrationV2ThreadShell = {
    id: childId,
    projectId: ProjectId.make("project"),
    title: "派发前核对 Skill 副本",
    createdBy: "agent",
    creationSource: "mcp",
    providerInstanceId: provider,
    modelSelection: { instanceId: provider, model: "model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: owner, parentThreadId: owner, relationshipToParent: "subagent" },
    forkedFrom: null,
    latestRunId: runId,
    latestRunCompletedAt: completed,
    activeRunId: status === "running" ? runId : null,
    status: version === null ? "idle" : status,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: time(0),
    updatedAt: completed ?? time(2_000),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
  };
  return deriveThreadSubagentsOverview({
    currentThreadId: owner,
    projection: { runs: [], subagents: [task] },
    shells: [shell],
  }).rows;
}

function narrowPanel() {
  const container = document.createElement("div");
  container.className = "w-[250px] max-w-full p-1.5 text-foreground";
  return container;
}

it("discloses a compact, safe delivery at narrow width and opens its own thread", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(290, 600);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const open = vi.fn();
  const container = narrowPanel();
  await using screen = await render(
    <SubagentDeliveries threadRef={parent} rows={rows()} onOpen={open} />,
    { container, locale: "zh" },
  );
  const entry = screen.getByRole("button", { name: "交付摘要 1 项待核对" });
  await expect.element(entry).toHaveAttribute("aria-expanded", "false");
  expect(container.querySelector("ul")).toBeNull();
  const button = entry.element();
  expect(getComputedStyle(button).fontSize).toBe("12px");
  expect(button.getBoundingClientRect().height).toBeLessThanOrEqual(28);
  const screenshotDir = import.meta.env.VITE_SUBAGENT_DELIVERIES_EVIDENCE;
  if (screenshotDir) {
    await page.screenshot({ element: container, path: `${screenshotDir}/collapsed.png` });
  }

  await entry.click();
  const source = screen.getByRole("button", { name: "派发前核对 Skill 副本" });
  await expect.element(source).toBeVisible();
  await expect.element(screen.getByText("https://example.test/actions/runs/56")).toBeVisible();
  expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(container.querySelector("a, img, button button")).toBeNull();
  expect(container.scrollWidth).toBe(container.clientWidth);
  for (const control of container.querySelectorAll("button")) {
    expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(
      container.getBoundingClientRect().right,
    );
  }
  if (screenshotDir) {
    await page.screenshot({ element: container, path: `${screenshotDir}/expanded-narrow.png` });
  }
  await source.click();
  expect(open).toHaveBeenCalledExactlyOnceWith(childId);

  await screen.getByRole("button", { name: "标为已看" }).click();
  await expect
    .element(screen.getByRole("button", { name: "交付摘要 0 项待核对" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("button", { name: "已看 · 恢复待核对" })).toBeVisible();
  const key = Object.keys(localStorage).find((item) =>
    item.startsWith("t3code:subagent-deliveries:"),
  );
  expect(key).toContain(parent.environmentId);
  expect(JSON.parse(localStorage.getItem(key!)!)).toEqual({
    [childId]: '["delivery-task","child-run-1",2000]',
  });

  await screen.rerender(
    <SubagentDeliveries threadRef={parent} rows={rows("running")} onOpen={open} />,
  );
  expect(container.querySelector("[data-subagent-deliveries]")).toBeNull();
  await screen.rerender(
    <SubagentDeliveries threadRef={parent} rows={rows("completed", 2)} onOpen={open} />,
  );
  await expect.element(entry).toBeVisible();
  await expect.element(screen.getByText(/补上重跑后的检查记录/)).toBeVisible();
  await screen.getByRole("button", { name: "标为已看" }).click();
  await screen.getByRole("button", { name: "已看 · 恢复待核对" }).click();
  await expect.element(entry).toBeVisible();
});

it("restores a mark only for the same environment, parent, child and version", async () => {
  const open = vi.fn();
  const owner = { ...parent, threadId: ThreadId.make("persist-parent") };
  const otherEnv = { ...owner, environmentId: EnvironmentId.make("other-env") };
  const otherParent = { ...owner, threadId: ThreadId.make("other-parent") };
  const ui = (scope = owner) => (
    <SubagentDeliveries
      key={JSON.stringify(scope)}
      threadRef={scope}
      rows={rows("completed", 1, scope.threadId)}
      onOpen={open}
    />
  );
  await using screen = await render(ui());
  const pending = screen.getByRole("button", { name: "Deliveries 1 to review" });
  await pending.click();
  await screen.getByRole("button", { name: "Mark as seen" }).click();
  await screen.rerender(ui(otherEnv));
  await expect.element(pending).toHaveAttribute("aria-expanded", "false");
  await screen.rerender(ui(otherParent));
  await expect.element(pending).toHaveAttribute("aria-expanded", "false");
  await screen.rerender(ui());
  await expect
    .element(screen.getByRole("button", { name: "Deliveries 0 to review" }))
    .toHaveAttribute("aria-expanded", "false");
});

it("keeps unversioned marks in memory and can mark a version when storage rejects writes", async () => {
  const open = vi.fn();
  const owner = { ...parent, threadId: ThreadId.make("blocked-storage-parent") };
  const ui = (version: number | null) => (
    <SubagentDeliveries
      threadRef={owner}
      rows={rows("completed", version, owner.threadId)}
      onOpen={open}
    />
  );
  await using screen = await render(ui(null));
  using write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  using _log = vi.spyOn(console, "error").mockImplementation(() => {});
  await screen.getByRole("button", { name: "Deliveries 1 to review" }).click();
  const mark = screen.getByRole("button", { name: "Mark as seen" });
  const seen = screen.getByRole("button", { name: "Deliveries 0 to review" });
  await mark.click();
  await expect.element(seen).toBeVisible();
  expect(write).not.toHaveBeenCalled();
  await screen.rerender(ui(1));
  await mark.click();
  expect(write).toHaveBeenCalledOnce();
  await expect.element(seen).toBeVisible();
});
