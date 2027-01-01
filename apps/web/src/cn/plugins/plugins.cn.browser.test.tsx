// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): stands in for the connections to two machines; the client, runtime and plugin code run for real.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

interface Fixture {
  readonly code: string;
  enabled: boolean;
}
interface Machine {
  readonly plugins: Map<string, Fixture>;
  /** Replaces a reply, or holds it back while it is pending. */
  reply: ((path: string) => Promise<Response | null> | Response | null) | null;
  readonly requests: string[];
}
const machines = vi.hoisted(() => new Map<string, unknown>()) as Map<string, Machine>;

vi.mock(import("@t3tools/client-runtime/state/deviceHubAccess"), async (original) => {
  const Effect = await import("effect/Effect");
  return {
    ...(await original()),
    resolveDeviceHubAccess: ({ prepared }) =>
      Effect.succeed({
        httpBase: `https://${prepared.environmentId}.test`,
        credentials: false,
      }) as never,
    withDeviceHubQuery: (url) => url,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const Atom = await import("effect/reactivity/Atom");
  const Option = await import("effect/Option");
  const actual = await original();
  return {
    ...actual,
    useEnvironmentScope: () => true,
    environmentSession: {
      ...actual.environmentSession,
      preparedConnectionValueAtom: Atom.family((environmentId: string) =>
        Atom.make(Option.some({ environmentId })),
      ) as never,
    },
  };
});
vi.mock(import("~/state/presentation"), async (original) => {
  const Atom = await import("effect/reactivity/Atom");
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      environmentIdsAtom: Atom.keepAlive(Atom.make([])) as never,
      connectedEnvironmentIdsAtom: Atom.keepAlive(Atom.make([])) as never,
    },
  };
});
vi.mock(import("~/components/settings/SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: () => ({ environment: settingsMachine }) as never,
}));
vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ dialogs: { confirm: async () => true } }) as never,
}));
let settingsMachine: { readonly environmentId: string; readonly label: string } | null = null;

import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useClosedViewStore } from "~/closedViewStore";
import { RightPanelTabs, type RightPanelTabsProps } from "~/components/RightPanelTabs";
import { hostRightPanel, useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSummaries } from "~/state/presentation";
import { render } from "../../../test/render";
import { PluginPanel } from "./PluginPanel.cn";
import {
  approvePlugin,
  changePlugins,
  pluginKey,
  refreshPlugins,
  startPlugins,
  usePluginStore,
} from "./pluginRuntime.cn";
import { PluginsSettings } from "./PluginsSettings.cn";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const bundleOf = (id: string, { code }: Fixture) =>
  JSON.stringify({ manifest: JSON.stringify({ id }), code });
const hash = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));

const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, window.location.href);
  const host = machines.get(url.hostname.replace(/\.test$/, ""));
  if (!host) return realFetch(input, init);
  const path = url.pathname.replace("/api/cn/plugins", "") || "/";
  host.requests.push(path);
  const reply = await host.reply?.(path);
  if (reply) return reply;
  if (path === "/bundle") {
    const id = url.searchParams.get("id")!;
    return new Response(bundleOf(id, host.plugins.get(id)!));
  }
  const action = init?.body ? JSON.parse(String(init.body)) : null;
  if (action?.action === "uninstall") host.plugins.delete(action.id);
  else if (action) host.plugins.get(action.id)!.enabled = action.action === "enable";
  return json({
    plugins: [...host.plugins].map(([id, plugin]) => ({
      id,
      name: id,
      version: "1",
      description: "",
      enabled: plugin.enabled,
      sha256: hash(bundleOf(id, plugin)),
    })),
  });
};
startPlugins();

/** What the connection layer reports: the machines this client knows, and those connected now. */
const setMachines = (known: ReadonlyArray<EnvironmentId>, connected = known) => {
  appAtomRegistry.set(environmentSummaries.environmentIdsAtom as never, known as never);
  appAtomRegistry.set(
    environmentSummaries.connectedEnvironmentIdsAtom as never,
    connected as never,
  );
};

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
  const http: Machine = { plugins: new Map(), reply: null, requests: [] };
  const install = (id: string, code: string, enabled = false) =>
    http.plugins.set(id, { code, enabled });
  machines.set(environmentId, http);
  for (const [id, code] of Object.entries(plugins)) install(id, code);
  const installed = (id: string) =>
    usePluginStore.getState().environments[environmentId]!.plugins!.find((p) => p.id === id)!;
  const instance = (id: string) =>
    usePluginStore.getState().instances[pluginKey(environmentId, id)];
  const settled = (id: string) =>
    vi.waitFor(() => expect(instance(id)?.phase).toMatch(/active|failed/));
  const enable = async (id: string) => {
    await changePlugins(environmentId, { action: "enable", id, sha256: installed(id).sha256 });
    await settled(id);
  };
  const uninstall = (id: string) =>
    changePlugins(environmentId, { action: "uninstall", id, sha256: installed(id).sha256 });
  /** Confirmed and enabled in another window of this client. */
  const enableElsewhere = (id: string, code: string) => {
    install(id, code, true);
    const key = "t3code:cn-plugin-approvals:v1";
    const approvals = JSON.parse(localStorage.getItem(key) ?? "{}");
    approvals[pluginKey(environmentId, id)] = hash(bundleOf(id, { code, enabled: true }));
    localStorage.setItem(key, JSON.stringify(approvals));
  };
  return {
    environmentId,
    http,
    install,
    installed,
    instance,
    settled,
    enable,
    uninstall,
    enableElsewhere,
  };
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
  await approvePlugin(host.environmentId, "notes", host.installed("notes").sha256);
  await expect.element(screen.getByRole("button", { name: "two thread 0" })).toBeVisible();

  await host.uninstall("notes");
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
  const reviewed = second.installed("notes").sha256;
  const approval = approvePlugin(second.environmentId, "notes", reviewed);
  second.http.reply = (path) =>
    path === "/bundle"
      ? new Response(`${bundleOf("notes", second.http.plugins.get("notes")!)} `)
      : null;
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
    sha256: host.installed("slow").sha256,
  });
  await vi.waitFor(() => expect(view.finish).toBeTypeOf("function"));
  await changePlugins(host.environmentId, { action: "disable", id: "slow" });
  view.finish();
  await vi.waitFor(() => expect(view.cleaned).toBe(true));
  expect(host.instance("slow")).toBeUndefined();
});

it("stops an uninstalled plugin and frees the settings page when storage refuses the record", async () => {
  const view = window as unknown as { disposed: number };
  view.disposed = 0;
  const code = panelCode("one", "host.onDispose(() => window.disposed++);");
  const host = machine({ notes: code });
  await refreshPlugins(host.environmentId);
  await host.enable("notes");
  const refuse = () =>
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage denied");
    });
  {
    using _refused = refuse();
    await expect(host.uninstall("notes")).rejects.toThrow();
  }
  expect([host.instance("notes"), view.disposed]).toEqual([undefined, 1]);

  // The same contents, enabled by another client. The confirmation that could not be deleted does
  // not count any more, and one that cannot be kept runs nothing.
  host.install("notes", code, true);
  await refreshPlugins(host.environmentId);
  expect(host.instance("notes")).toBeUndefined();
  settingsMachine = { environmentId: host.environmentId, label: "m" };
  await using screen = await render(<PluginsSettings />, { router: "/" });
  const review = screen.getByRole("button", { name: "Review…" });
  await expect.element(review).toBeVisible();
  using _refused = refuse();
  await review.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Uninstall" })).toBeEnabled();
  expect(host.instance("notes")).toBeUndefined();
});

it("keeps what another window confirmed after this one could not store its withdrawal", async () => {
  const key = "t3code:cn-plugin-approvals:v1";
  const host = machine({ notes: panelCode("one"), other: panelCode("other") });
  await refreshPlugins(host.environmentId);
  await host.enable("notes");
  const notes = pluginKey(host.environmentId, "notes");
  {
    using _refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage denied");
    });
    await expect(host.uninstall("notes")).rejects.toThrow();
  }
  const theirs = "a".repeat(64);
  const stored = JSON.parse(localStorage.getItem(key)!) as Record<string, string>;
  localStorage.setItem(key, JSON.stringify({ ...stored, [notes]: theirs }));
  await host.enable("other");
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
    [notes]: theirs,
    [pluginKey(host.environmentId, "other")]: host.installed("other").sha256,
  });
});

it("refuses a malformed list from one machine and leaves the others working", async () => {
  const good = machine({ notes: panelCode("good") });
  const bad = machine({});
  await refreshPlugins(good.environmentId);
  const row = {
    id: "a",
    name: "a",
    version: "1",
    description: "",
    enabled: true,
    sha256: "0",
  };
  for (const plugins of [[null], [{ ...row, id: 1 }], [row, row], {}]) {
    bad.http.reply = () => json({ plugins });
    await refreshPlugins(bad.environmentId);
    const state = usePluginStore.getState().environments[bad.environmentId]!;
    expect([state.plugins, typeof state.error]).toEqual([null, "string"]);
  }
  await good.enable("notes");
  expect(good.instance("notes")?.phase).toBe("active");
});

it("retries a failed download on reconnect and finds a first install on focus", async () => {
  const host = machine({});
  host.enableElsewhere("notes", panelCode("notes"));
  host.http.reply = (path) => (path === "/bundle" ? json({}, 502) : null);
  setMachines([host.environmentId]);
  await vi.waitFor(() => expect(host.instance("notes")?.phase).toBe("failed"));
  host.http.reply = null;
  setMachines([host.environmentId], []);
  setMachines([host.environmentId]);
  await vi.waitFor(() => expect(host.instance("notes")?.phase).toBe("active"));

  const empty = machine({});
  setMachines([empty.environmentId]);
  await vi.waitFor(() =>
    expect(usePluginStore.getState().environments[empty.environmentId]?.plugins).toEqual([]),
  );
  empty.enableElsewhere("notes", panelCode("first"));
  const before = empty.http.requests.length;
  for (let index = 0; index < 5; index++) window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(empty.instance("notes")?.phase).toBe("active"));
  // One list and one download, however often the window is focused meanwhile.
  expect(empty.http.requests.length - before).toBe(2);
});

it("ignores a list that arrives after its machine was removed", async () => {
  const host = machine({});
  host.enableElsewhere("notes", panelCode("late"));
  const held = Promise.withResolvers<null>();
  host.http.reply = (path) => (path === "/" ? held.promise : null);
  setMachines([host.environmentId]);
  await vi.waitFor(() => expect(host.http.requests).toEqual(["/"]));
  setMachines([]);
  held.resolve(null);
  // A whole start elsewhere takes more steps than the late answer would need here.
  const other = machine({ notes: panelCode("other") });
  await refreshPlugins(other.environmentId);
  await other.enable("notes");
  expect(host.http.requests).toEqual(["/"]);
  expect(host.instance("notes")).toBeUndefined();
  expect(usePluginStore.getState().environments[host.environmentId]).toBeUndefined();
});

it("leaves a removed machine alone when a change to it fails late", async () => {
  const host = machine({ notes: panelCode("notes"), other: panelCode("other") });
  const { environmentId } = host;
  setMachines([environmentId]);
  await refreshPlugins(environmentId);
  settingsMachine = { environmentId, label: "m" };
  const gone = () => {
    expect(host.instance("other")).toBeUndefined();
    expect(usePluginStore.getState().environments[environmentId]).toBeUndefined();
  };
  {
    await using screen = await render(<PluginsSettings />, { router: "/" });
    const idle = screen.getByRole("button", { name: "Refresh" });
    await expect.element(screen.getByText("other", { exact: true })).toBeVisible();
    await refreshPlugins(environmentId);
    const answer = Promise.withResolvers<Response>();
    host.http.reply = () => answer.promise;
    await screen.getByRole("button", { name: "Uninstall" }).first().click();
    await expect.element(idle).toBeDisabled();
    await vi.waitFor(() => expect(host.http.requests.at(-1)).toBe("/"));
    setMachines([]);
    host.http.reply = null;
    const before = host.http.requests.length;
    answer.resolve(json({ error: "late" }, 409));
    await expect.element(idle).toBeEnabled();
    expect(host.http.requests.length).toBe(before);
    gone();
  }

  // Removed while this client fails to record the confirmation.
  setMachines([environmentId]);
  await refreshPlugins(environmentId);
  await host.enable("other");
  using _refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    queueMicrotask(() => setMachines([]));
    throw new Error("storage denied");
  });
  await expect(host.enable("notes")).rejects.toThrow();
  gone();
});

it("contains a cleanup that rejects and runs one registered after the stop", async () => {
  const view = window as unknown as { late: number; register: () => void };
  view.late = 0;
  const host = machine({
    notes: `exports.activate = (host) => {
      host.onDispose(async () => { throw new Error("cleanup broke"); });
      window.register = () => host.onDispose(() => window.late++);
    };`,
  });
  using logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  const rejections: unknown[] = [];
  const onRejection = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    rejections.push(event.reason);
  };
  window.addEventListener("unhandledrejection", onRejection);
  await refreshPlugins(host.environmentId);
  await host.enable("notes");
  await changePlugins(host.environmentId, { action: "disable", id: "notes" });
  view.register();
  // The browser reports rejections in order, so the plugin's would come before this one.
  void Promise.reject("control");
  await vi.waitFor(() => expect(rejections).toContain("control"));
  window.removeEventListener("unhandledrejection", onRejection);
  const reported = logged.mock.calls.filter(([text]) => /failed to clean up/.test(String(text)));
  expect([rejections, view.late, reported.length]).toEqual([["control"], 1, 1]);
});

const noop = () => {};
const tabs = (
  threadRef: RightPanelTabsProps["pluginThreadRef"],
  surfaces: RightPanelTabsProps["surfaces"],
) => (
  <RightPanelTabs
    mode="inline"
    keybindings={[]}
    getShortcutContext={() => ({}) as never}
    surfaces={surfaces}
    environmentId={threadRef!.environmentId}
    pluginThreadRef={threadRef}
    activeSurfaceId={surfaces[0]?.id ?? null}
    pendingSurfaceIds={new Set()}
    previewSessions={{}}
    desktopByTabId={{}}
    terminalLabelsById={new Map()}
    onActivate={noop}
    onCloseSurface={noop}
    onCloseSelectedSurfaces={noop}
    onCloseOtherSurfaces={noop}
    onCloseSurfacesToRight={noop}
    onCloseAllSurfaces={noop}
    onCopyFilePath={noop}
    onAddBrowser={noop}
    onAddBrowserInProfile={noop}
    onAddTerminal={noop}
    onAddDiff={noop}
    onAddFiles={noop}
    onAddPullRequest={noop}
    onAddPullRequests={noop}
    onAddDevice={noop}
    browserAvailable
    terminalAvailable
    diffAvailable
    filesAvailable
    pullRequestAvailable
    pullRequestsAvailable
    deviceAvailable
  >
    {null}
  </RightPanelTabs>
);
const threadOf = (environmentId: EnvironmentId, id: string) => ({
  environmentId,
  threadId: ThreadId.make(id),
});
const surfacesOf = (ref: ReturnType<typeof threadOf>) =>
  useRightPanelStore.getState().byThreadKey[scopedThreadKey(ref)]?.surfaces ?? [];

it("offers the panels of the thread it is shown for, not of the main window's route", async () => {
  const host = machine({ notes: panelCode("Notes") });
  await refreshPlugins(host.environmentId);
  await host.enable("notes");
  const popped = threadOf(host.environmentId, "popped");
  await using screen = await render(tabs(popped, []), { router: "/" });
  await screen.getByRole("button", { name: "Notes" }).click();
  expect(surfacesOf(popped).map(({ id }) => id)).toEqual(["plugin:notes:main"]);
});

it("opens a side chat's panel in its own thread and keeps closed ones out of the reopen history", () => {
  const [parent, side] = ["parent", "side"].map((id) => threadOf(EnvironmentId.make("m"), id));
  const unhost = hostRightPanel(side!, parent!);
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.getState().openPlugin(side!, "notes", "main", "Notes");
  unhost();
  expect.soft([surfacesOf(parent!).length, surfacesOf(side!).length]).toEqual([0, 1]);
  // An older build cannot reopen a plugin tab and would stay stuck on it.
  for (const ref of [parent!, side!]) {
    useRightPanelStore.getState().closeSurface(ref, "plugin:notes:main");
  }
  expect(useClosedViewStore.getState().entries).toEqual([]);
});

it("names an open tab after the running version and the app's language", async () => {
  const titled = (word: string) => `exports.activate = (host) => host.panels.register([{
    id: "main", component: () => null,
    get title() { return ${JSON.stringify(word)} + " " + document.documentElement.lang; },
  }]);`;
  const host = machine({ notes: titled("Old") });
  document.documentElement.lang = "en";
  await refreshPlugins(host.environmentId);
  await host.enable("notes");
  const ref = threadOf(host.environmentId, "titles");
  useRightPanelStore.getState().openPlugin(ref, "notes", "main", "Old en");
  await using _screen = await render(tabs(ref, surfacesOf(ref)), { router: "/" });
  const tab = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.element(tab("Old en")).toBeVisible();

  host.install("notes", titled("New"), true);
  await refreshPlugins(host.environmentId);
  // While nothing runs, the tab keeps the name it was opened with.
  await expect.element(tab("Old en")).toBeVisible();
  await approvePlugin(host.environmentId, "notes", host.installed("notes").sha256);
  await expect.element(tab("New en")).toBeVisible();
  document.documentElement.lang = "zh";
  await expect.element(tab("New zh")).toBeVisible();
  document.documentElement.lang = "en";
});

it("keeps the right panel working whatever a plugin's title does", async () => {
  const view = window as unknown as { reads: number };
  view.reads = 0;
  const titled = (getter: string) => `exports.activate = (host) => host.panels.register([{
    id: "main", component: () => null, get title() { ${getter} },
  }]);`;
  const host = machine({
    restless: titled("return 'Read ' + ++window.reads;"),
    throws: titled("throw new Error('no title');"),
    number: titled("return 7;"),
  });
  await refreshPlugins(host.environmentId);
  const ref = threadOf(host.environmentId, "odd-titles");
  for (const id of ["restless", "throws", "number"]) {
    await host.enable(id);
    useRightPanelStore.getState().openPlugin(ref, id, "main", "saved");
  }
  await using screen = await render(tabs(ref, surfacesOf(ref)), { router: "/" });
  const names = () =>
    screen
      .getByRole("button", { name: /^(Read \d+|main)$/ })
      .elements()
      .map((element) => element.textContent);
  await vi.waitFor(() => expect(names()).toEqual([`Read ${view.reads}`, "main", "main"]));
  // Only a change of language asks for the title again.
  const before = view.reads;
  document.documentElement.lang = "fr";
  await vi.waitFor(() => expect(names()).toEqual([`Read ${before + 1}`, "main", "main"]));
  document.documentElement.lang = "en";
  await vi.waitFor(() => expect(view.reads).toBe(before + 2));
});
