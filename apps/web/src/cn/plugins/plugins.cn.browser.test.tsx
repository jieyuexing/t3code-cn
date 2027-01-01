// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): stands in for the machine's HTTP route only; the plugin code runs for real.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { expect, it, vi } from "vite-plus/test";

import type { InstalledPlugin, PluginAction } from "./pluginClient.cn";

interface Fixture {
  readonly code: string;
  enabled: boolean;
}
const { machines, swapped } = vi.hoisted(() => ({
  machines: new Map<string, Map<string, unknown>>(),
  /** Machines that send other contents than the ones they listed. */
  swapped: new Set<string>(),
}));

vi.mock(import("./pluginClient.cn"), () => {
  const pluginsOf = (environmentId: string) => machines.get(environmentId) as Map<string, Fixture>;
  const bundleOf = (id: string, { code }: Fixture) =>
    JSON.stringify({ manifest: JSON.stringify({ id }), code });
  const hash = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));
  return {
    requestPlugins: async (environmentId: EnvironmentId, action?: PluginAction) => {
      const plugins = pluginsOf(environmentId);
      if (action?.action === "uninstall") plugins.delete(action.id);
      else if (action && action.action !== "install") {
        plugins.get(action.id)!.enabled = action.action === "enable";
      }
      return [...plugins].map(([id, plugin]): InstalledPlugin => ({
        id,
        name: id,
        version: "1",
        description: "",
        enabled: plugin.enabled,
        sha256: hash(bundleOf(id, plugin)),
        error: null,
      }));
    },
    requestPluginBundle: async (environmentId: EnvironmentId, id: string) =>
      bundleOf(id, pluginsOf(environmentId).get(id)!) + (swapped.has(environmentId) ? " " : ""),
  };
});

import { render } from "../../../test/render";
import { PluginPanel } from "./PluginPanel.cn";
import {
  approvePlugin,
  changePlugins,
  pluginKey,
  refreshPlugins,
  usePluginStore,
} from "./pluginRuntime.cn";

const panelCode = (text: string, extra = "") => `
  const { useState } = require("react");
  const { jsx } = require("react/jsx-runtime");
  exports.activate = (host) => {
    ${extra}
    host.panels.register([{ id: "main", title: ${JSON.stringify(text)}, component: ({ threadRef }) => {
      const [count, setCount] = useState(0);
      return jsx("button", { onClick: () => setCount(count + 1), children: ${JSON.stringify(text)} + " " + threadRef.threadId + " " + count });
    } }]);
  };`;

let machineCount = 0;
function machine(plugins: Record<string, string>) {
  const environmentId = EnvironmentId.make(`plugin-machine-${++machineCount}`);
  const install = (id: string, code: string, enabled = false) =>
    machines.get(environmentId)!.set(id, { code, enabled } satisfies Fixture);
  machines.set(environmentId, new Map());
  for (const [id, code] of Object.entries(plugins)) install(id, code);
  const installed = (id: string) =>
    usePluginStore.getState().environments[environmentId]!.plugins!.find((p) => p.id === id)!;
  const instance = (id: string) =>
    usePluginStore.getState().instances[pluginKey(environmentId, id)];
  const settled = (id: string) =>
    vi.waitFor(() => expect(instance(id)?.phase).toMatch(/active|failed/));
  const enable = async (id: string) => {
    await changePlugins(environmentId, { action: "enable", id, sha256: installed(id).sha256! });
    await settled(id);
  };
  return { environmentId, install, installed, instance, settled, enable };
}

const panel = (environmentId: EnvironmentId, pluginId: string, onClose = () => {}) => (
  <PluginPanel
    surface={{
      id: `plugin:${pluginId}:main`,
      kind: "plugin",
      pluginId,
      panelId: "main",
      title: "",
    }}
    threadRef={{ environmentId, threadId: ThreadId.make("thread") }}
    visible
    onCloseSurface={onClose}
  />
);

it("runs, updates, stops and removes a plugin in an open tab", async () => {
  const host = machine({ notes: panelCode("one", "host.onDispose(() => window.disposed++);") });
  const view = window as unknown as { disposed: number };
  view.disposed = 0;
  const onClose = vi.fn();
  await using screen = await render(panel(host.environmentId, "notes", onClose), {
    router: "/",
  });
  await refreshPlugins(host.environmentId);
  expect(host.instance("notes")).toBeUndefined();

  await host.enable("notes");
  await screen.getByRole("button", { name: "one thread 0" }).click();
  await expect.element(screen.getByRole("button", { name: "one thread 1" })).toBeVisible();

  // New contents stop the old code at once and wait for the user, here and after any refresh.
  host.install("notes", panelCode("two"), true);
  await refreshPlugins(host.environmentId);
  expect([host.instance("notes"), view.disposed]).toEqual([undefined, 1]);
  await expect.element(screen.getByText("Close tab")).toBeVisible();
  await approvePlugin(host.environmentId, "notes", host.installed("notes").sha256!);
  await expect.element(screen.getByRole("button", { name: "two thread 0" })).toBeVisible();

  await changePlugins(host.environmentId, { action: "uninstall", id: "notes" });
  await screen.getByText("Close tab").click();
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps each broken plugin's failure to itself and says why", async () => {
  const broken = {
    syntax: ["exports.activate = (", /Unexpected/],
    throws: [`throw new Error("top level")`, /top level/],
    noActivate: ["exports.other = 1", /no activate/],
    imports: [`require("node:fs")`, /cannot import "node:fs"/],
    activation: [`exports.activate = async () => { throw new Error("late") }`, /late/],
    duplicate: [
      `exports.activate = (host) => { const p = { id: "main", title: "x", component: () => null }; host.panels.register([p, p]); }`,
      /registered twice/,
    ],
  } satisfies Record<string, [string, RegExp]>;
  const host = machine({
    good: panelCode("good"),
    render: `exports.activate = (host) => host.panels.register([{ id: "main", title: "x", component: () => { throw new Error("render broke"); } }]);`,
    ...Object.fromEntries(Object.entries(broken).map(([id, [code]]) => [id, code])),
  });
  await refreshPlugins(host.environmentId);
  for (const [id, [, reason]] of Object.entries(broken)) {
    await host.enable(id);
    expect(host.instance(id)).toMatchObject({ phase: "failed", panels: [] });
    expect(host.instance(id)!.error).toMatch(reason);
  }

  await host.enable("render");
  await host.enable("good");
  using _error = vi.spyOn(console, "error").mockReturnValue(undefined);
  await using screen = await render(
    <>
      {panel(host.environmentId, "render")}
      {panel(host.environmentId, "good")}
    </>,
    { router: "/" },
  );
  await expect.element(screen.getByText("render broke")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "good thread 0" })).toBeVisible();
  expect(host.instance("render")!.error).toBe("render broke");
});

it("keeps machines apart and runs nothing whose contents were not confirmed", async () => {
  const first = machine({ notes: panelCode("first") });
  const second = machine({ notes: panelCode("second") });
  await refreshPlugins(first.environmentId);
  await refreshPlugins(second.environmentId);
  await first.enable("notes");
  expect(second.instance("notes")).toBeUndefined();

  // Enabled there by another client: still unconfirmed here.
  second.install("notes", panelCode("second"), true);
  await refreshPlugins(second.environmentId);
  expect(second.instance("notes")).toBeUndefined();
  expect(first.instance("notes")?.phase).toBe("active");

  // A download that differs from the confirmed contents is refused.
  const reviewed = second.installed("notes").sha256!;
  const approval = approvePlugin(second.environmentId, "notes", reviewed);
  swapped.add(second.environmentId);
  await approval;
  await second.settled("notes");
  expect(second.instance("notes")).toMatchObject({ phase: "failed", panels: [] });
  await changePlugins(second.environmentId, { action: "disable", id: "notes" });
  expect(second.instance("notes")).toBeUndefined();
  expect(first.instance("notes")?.phase).toBe("active");
});

it("discards a plugin that was stopped while it was still starting", async () => {
  const view = window as unknown as { finish: () => void; cleaned: boolean };
  const host = machine({
    slow: `exports.activate = (host) => new Promise((resolve) => { window.finish = () => resolve(() => { window.cleaned = true; }); });`,
  });
  await refreshPlugins(host.environmentId);
  await changePlugins(host.environmentId, {
    action: "enable",
    id: "slow",
    sha256: host.installed("slow").sha256!,
  });
  await vi.waitFor(() => expect(view.finish).toBeTypeOf("function"));
  await changePlugins(host.environmentId, { action: "disable", id: "slow" });
  view.finish();
  await vi.waitFor(() => expect(view.cleaned).toBe(true));
  expect(host.instance("slow")).toBeUndefined();
});
