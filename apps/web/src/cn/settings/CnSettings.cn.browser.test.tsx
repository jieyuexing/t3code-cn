import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom, AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  status: { _tag: "Loading" } as unknown,
  t3Json: null as string | null,
  promptSuggestionsEnabled: true,
}));

vi.mock(import("./cnStatus.cn"), async (original) => ({
  ...(await original()),
  useCnServerStatus: (() => state.status) as never,
}));
vi.mock(import("~/components/files/projectFilesQueryState"), async (original) => ({
  ...(await original()),
  getProjectFileQueryAtom: (() =>
    Atom.make(
      AsyncResult.success(
        state.t3Json === null
          ? { contents: "", exists: false, truncated: false }
          : { contents: state.t3Json, exists: true, truncated: false },
      ),
    )) as never,
}));
vi.mock(import("~/components/settings/useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((selector: (settings: { promptSuggestionsEnabled: boolean }) => unknown) =>
    selector({ promptSuggestionsEnabled: state.promptSuggestionsEnabled })) as never,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { useBrowserStudyStore } from "../../browser/study/browserStudyStore.cn";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import {
  DispatchStatusSection,
  PromptSuggestionsStatusSection,
} from "./AssistantStatusSections.cn";
import { BrowserCnSettings } from "./BrowserCnSettings.cn";
import { ProjectCheckpointsStatus } from "./ProjectCheckpointsStatus.cn";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");

function fresh() {
  const reset = () => {
    useBrowserStudyStore.setState({ enabled: true, blockedHosts: [] });
    state.status = { _tag: "Loading" };
    state.t3Json = null;
    state.promptSuggestionsEnabled = true;
  };
  reset();
  return { [Symbol.dispose]: reset };
}

describe("browser word lookup setting", () => {
  it("is on by default, turns lookup off, and gives back a site that was muted", async () => {
    using _fresh = fresh();
    await using screen = await render(<BrowserCnSettings />);
    const toggle = screen.getByRole("switch", { name: "Look up words while browsing" });
    await expect.element(toggle).toBeChecked();
    await expect
      .element(screen.getByText("None. Turn lookup off for a site from the browser's AI menu."))
      .toBeVisible();

    await toggle.click();
    expect(useBrowserStudyStore.getState().enabled).toBe(false);

    useBrowserStudyStore.getState().setHostBlocked("example.com", true);
    const remove = screen.getByRole("button", { name: "Look up words on example.com again" });
    await remove.click();
    expect(useBrowserStudyStore.getState().blockedHosts).toEqual([]);
  });

  it("says the userscript status needs the desktop app in a browser", async () => {
    using _fresh = fresh();
    await using screen = await render(<BrowserCnSettings />);
    await expect.element(screen.getByText("Available in the desktop app.")).toBeVisible();
  });
});

describe("read-only fork status", () => {
  it("shows the dispatch files and tiers the server reads", async () => {
    using _fresh = fresh();
    state.status = {
      _tag: "Ready",
      status: {
        dispatch: {
          bridgeFile: "/state/cn-dispatch-balancer.json",
          configured: true,
          enabled: true,
          configPath: "/universe/host/config/dispatch.json",
          leadTiers: ["T0", "T1"],
          multiDevice: { enabled: true, respectClientSettings: true, clientLoadBalancing: false },
        },
      },
    };
    await using screen = await render(<DispatchStatusSection environmentId={ENVIRONMENT_ID} />);
    await expect.element(screen.getByText(/\/state\/cn-dispatch-balancer\.json/)).toBeVisible();
    await expect.element(screen.getByText("/universe/host/config/dispatch.json")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Only threads on T0/T1 models may call delegate_task, t3_thread_launch, or create_threads.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("Follows the Load balancing switch in Connections, which is off."))
      .toBeVisible();
  });

  it("shows the Prompt suggestions value that gates the advisor", async () => {
    using _fresh = fresh();
    state.promptSuggestionsEnabled = false;
    await using screen = await render(<PromptSuggestionsStatusSection />);
    await expect.element(screen.getByText("Off", { exact: true })).toBeVisible();
  });

  it("shows when a checkout's t3.json turns checkpoints off", async () => {
    using _fresh = fresh();
    const member = {
      id: ProjectId.make("project-1"),
      environmentId: ENVIRONMENT_ID,
      workspaceRoot: "/work/universe",
      physicalProjectKey: "environment-local:/work/universe",
    } as SidebarProjectGroupMember;

    state.t3Json = JSON.stringify({ disableCheckpoints: true });
    await using off = await render(<ProjectCheckpointsStatus members={[member]} />);
    await expect
      .element(off.getByText(/^Off: this checkout's t3\.json sets disableCheckpoints/))
      .toBeVisible();
    await off.unmount();

    state.t3Json = null;
    await using on = await render(<ProjectCheckpointsStatus members={[member]} />);
    await expect.element(on.getByText(/^On\. Each turn records a Git checkpoint/)).toBeVisible();
  });
});
