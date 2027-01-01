import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { getMessages, msg } from "gt-react";
import * as React from "react";
import * as JsxRuntime from "react/jsx-runtime";
import { create } from "zustand";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSummaries } from "~/state/presentation";

import {
  type InstalledPlugin,
  type PluginAction,
  requestPluginBundle,
  requestPlugins,
} from "./pluginClient.cn";

// The host API is a subset of pingdotgg/t3code#40222's `@t3tools/plugin-sdk/web`.
export interface PluginPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly surface: { readonly id: string; readonly kind: string };
  readonly visible: boolean;
}
export interface PluginPanelRegistration {
  readonly id: string;
  /** May be a getter, so a plugin can follow the app's language. */
  readonly title: string;
  readonly component: React.ComponentType<PluginPanelProps>;
}
interface PluginPanel extends PluginPanelRegistration {
  readonly registration: PluginPanelRegistration;
}
type Disposer = () => unknown;

export interface PluginInstance {
  readonly phase: "loading" | "active" | "failed";
  /** Why it failed, or what one of its panels last threw. */
  readonly error: string | null;
  readonly panels: ReadonlyArray<PluginPanel>;
}

interface PluginStore {
  readonly environments: Readonly<
    Record<
      string,
      { readonly plugins: ReadonlyArray<InstalledPlugin> | null; readonly error: string | null }
    >
  >;
  /** Plugins running in this window, by `pluginKey`. */
  readonly instances: Readonly<Record<string, PluginInstance>>;
  /** The contents this client's user confirmed, by `pluginKey`. */
  readonly approvals: Readonly<Record<string, string>>;
}

export const usePluginStore = create<PluginStore>()(() => ({
  environments: {},
  instances: {},
  approvals: {},
}));

export const pluginKey = (environmentId: EnvironmentId, pluginId: string) =>
  `${environmentId}\n${pluginId}`;
export const pluginErrorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

const APPROVALS_KEY = "t3code:cn-plugin-approvals:v1";
/** Confirmations withdrawn in this window that storage may still hold, having refused the change. */
const withdrawn = new Map<string, string>();

function storedApprovals(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(APPROVALS_KEY) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Another window may since have confirmed other contents, which count. */
const readApprovals = () =>
  Object.fromEntries(
    Object.entries(storedApprovals()).filter(([key, hash]) => withdrawn.get(key) !== hash),
  );

/** Takes effect at once; the promise only reports whether storage kept it. */
async function writeApproval(key: string, hash: string | null) {
  const stored = storedApprovals()[key];
  if (stored !== undefined) withdrawn.set(key, stored);
  const others = readApprovals();
  usePluginStore.setState({ approvals: others });
  const approvals = hash === null ? others : { ...others, [key]: hash };
  try {
    window.localStorage.setItem(APPROVALS_KEY, JSON.stringify(approvals));
  } catch {
    const m = await getMessages();
    throw new Error(m(msg("This device could not save your confirmation.")));
  }
  withdrawn.clear();
  usePluginStore.setState({ approvals });
}

/** Runs packed CommonJS. Inline scripts are what the desktop app's CSP allows; eval and blob: are not. */
function evaluate(pluginId: string, code: string): Record<string, unknown> {
  const slot = "__t3RunPlugin";
  const modules: Record<string, unknown> = { react: React, "react/jsx-runtime": JsxRuntime };
  const module = { exports: {} as Record<string, unknown> };
  let failure: { readonly cause: unknown } | null = { cause: "The plugin's script did not run." };
  const host = window as unknown as Record<string, unknown>;
  host[slot] = (run: (...args: ReadonlyArray<unknown>) => void) => {
    try {
      run(module, module.exports, (name: string) => {
        if (modules[name] === undefined) throw new Error(`Plugins cannot import "${name}".`);
        return modules[name];
      });
      failure = null;
    } catch (cause) {
      failure = { cause };
    }
  };
  // A syntax error is reported only to the window.
  const onError = (event: ErrorEvent) => {
    event.preventDefault();
    failure = { cause: event.error ?? event.message };
  };
  const script = document.createElement("script");
  script.textContent = `${slot}(function (module, exports, require) {${code}\n});\n//# sourceURL=t3-plugin/${pluginId}.js`;
  window.addEventListener("error", onError);
  document.head.append(script);
  window.removeEventListener("error", onError);
  script.remove();
  delete host[slot];
  if (failure !== null) throw failure.cause;
  return module.exports;
}

interface Run {
  readonly environmentId: EnvironmentId;
  readonly pluginId: string;
  readonly sha256: string;
  readonly disposers: Array<Disposer>;
  stopped: boolean;
  disposed: boolean;
  /** Its download failed, which the next look at the machine tries again. */
  retry: boolean;
}
const runs = new Map<string, Run>();

function setInstance(key: string, instance: PluginInstance | null) {
  usePluginStore.setState(({ instances: { [key]: _previous, ...instances } }) => ({
    instances: instance === null ? instances : { ...instances, [key]: instance },
  }));
}

async function cleanUp(run: Run, disposer: Disposer) {
  try {
    await disposer();
  } catch (cause) {
    console.error(`Plugin ${run.pluginId} failed to clean up`, cause);
  }
}

function dispose(run: Run) {
  run.disposed = true;
  for (const disposer of run.disposers.splice(0).reverse()) void cleanUp(run, disposer);
}

/** A plugin can register one after it was stopped, from work it had already started. */
function onDispose(run: Run, disposer: Disposer) {
  if (run.disposed) void cleanUp(run, disposer);
  else run.disposers.push(disposer);
}

function stop(key: string) {
  const run = runs.get(key);
  if (!run) return;
  runs.delete(key);
  run.stopped = true;
  setInstance(key, null);
  dispose(run);
}

/** Reads the plugin's own title once. Rendering uses the copy, so a getter cannot disturb it. */
function readPanel(registration: PluginPanelRegistration): PluginPanel {
  const { id, component } = registration;
  let title: unknown;
  try {
    title = registration.title;
  } catch {
    // Named by its id instead.
  }
  return { id, component, registration, title: typeof title === "string" ? title : id };
}

/** Called when the app's language changes. */
const readPanelsAgain = () =>
  usePluginStore.setState(({ instances }) => ({
    instances: Object.fromEntries(
      Object.entries(instances).map(([key, instance]) => [
        key,
        { ...instance, panels: instance.panels.map((panel) => readPanel(panel.registration)) },
      ]),
    ),
  }));

async function activate(run: Run): Promise<ReadonlyArray<PluginPanel>> {
  run.retry = true;
  const bundle = await requestPluginBundle(run.environmentId, run.pluginId, run.sha256);
  run.retry = false;
  if (run.stopped) return [];
  if (bytesToHex(sha256(utf8ToBytes(bundle))) !== run.sha256) {
    throw new Error("The machine sent other contents than the ones you confirmed.");
  }
  const { manifest, code } = JSON.parse(bundle) as { manifest: string; code: string };
  const plugin = evaluate(run.pluginId, code);
  if (typeof plugin.activate !== "function") throw new Error("The plugin exports no activate().");
  const panels = new Map<string, PluginPanel>();
  const disposer: unknown = await plugin.activate({
    React,
    environmentId: run.environmentId,
    manifest: JSON.parse(manifest) as unknown,
    onDispose: (callback: Disposer) => onDispose(run, callback),
    panels: {
      register: (registrations: ReadonlyArray<PluginPanelRegistration>) => {
        for (const panel of registrations) {
          if (!/^[\w.-]{1,128}$/.test(panel.id)) throw new Error(`Invalid panel id "${panel.id}".`);
          if (panels.has(panel.id)) throw new Error(`Panel id "${panel.id}" is registered twice.`);
          if (!panel.component) throw new Error(`Panel "${panel.id}" needs a component.`);
          panels.set(panel.id, readPanel(panel));
        }
      },
    },
  });
  if (typeof disposer === "function") onDispose(run, disposer as Disposer);
  return [...panels.values()];
}

async function start(key: string, run: Run) {
  runs.set(key, run);
  setInstance(key, { phase: "loading", error: null, panels: [] });
  try {
    const panels = await activate(run);
    if (!run.stopped) setInstance(key, { phase: "active", error: null, panels });
  } catch (cause) {
    if (!run.stopped) {
      setInstance(key, { phase: "failed", error: pluginErrorText(cause), panels: [] });
      dispose(run);
    }
  }
}

/** Starts and stops plugins until this window runs exactly what is enabled and confirmed. */
function reconcile(environmentId: EnvironmentId, plugins: ReadonlyArray<InstalledPlugin>) {
  const { approvals } = usePluginStore.getState();
  const wanted = new Map<string, Run>();
  for (const { id, enabled, sha256: hash } of plugins) {
    const key = pluginKey(environmentId, id);
    if (enabled && approvals[key] === hash) {
      wanted.set(key, {
        environmentId,
        pluginId: id,
        sha256: hash,
        disposers: [],
        stopped: false,
        disposed: false,
        retry: false,
      });
    }
  }
  for (const [key, run] of runs) {
    if (run.environmentId !== environmentId) continue;
    const failedDownload =
      run.retry && usePluginStore.getState().instances[key]?.phase === "failed";
    if (failedDownload || wanted.get(key)?.sha256 !== run.sha256) stop(key);
  }
  for (const [key, run] of wanted) if (!runs.has(key)) void start(key, run);
}

const queues = new Map<EnvironmentId, { tail: Promise<void> }>();

/**
 * One request per machine at a time, so an older answer never replaces a newer one. `isCurrent`
 * turns false when the machine is removed while the task waits for its answer.
 */
function enqueue(
  environmentId: EnvironmentId,
  task: (isCurrent: () => boolean) => Promise<void>,
): Promise<void> {
  const queue = queues.get(environmentId) ?? { tail: Promise.resolve() };
  queues.set(environmentId, queue);
  const isCurrent = () => queues.get(environmentId) === queue;
  const result = queue.tail.then(() => (isCurrent() ? task(isCurrent) : undefined));
  queue.tail = result.catch(() => undefined);
  return result;
}

/** A machine the user removed must not keep code running here, nor start any with a late answer. */
function forget(environmentId: EnvironmentId) {
  queues.delete(environmentId);
  for (const [key, run] of runs) if (run.environmentId === environmentId) stop(key);
  usePluginStore.setState(({ environments: { [environmentId]: _removed, ...environments } }) => ({
    environments,
  }));
}

const setEnvironment = (
  environmentId: EnvironmentId,
  next: Partial<PluginStore["environments"][string]>,
) =>
  usePluginStore.setState(({ environments }) => ({
    environments: {
      ...environments,
      [environmentId]: { plugins: null, error: null, ...environments[environmentId], ...next },
    },
  }));

async function look(environmentId: EnvironmentId, isCurrent: () => boolean, retry = false) {
  usePluginStore.setState({ approvals: readApprovals() });
  try {
    const plugins = await requestPlugins(environmentId);
    if (!isCurrent()) return;
    setEnvironment(environmentId, { plugins, error: null });
    if (retry) {
      const { instances } = usePluginStore.getState();
      for (const { id } of plugins) {
        const key = pluginKey(environmentId, id);
        if (instances[key]?.error) stop(key);
      }
    }
    reconcile(environmentId, plugins);
  } catch (cause) {
    if (isCurrent()) setEnvironment(environmentId, { error: pluginErrorText(cause) });
  }
}

/** Reads a machine's plugins and applies them. `retry` also restarts the ones that failed. */
export const refreshPlugins = (environmentId: EnvironmentId, retry = false) =>
  enqueue(environmentId, (isCurrent) => look(environmentId, isCurrent, retry));

/** Changes a machine's plugins. Enabling also records that this client's user confirmed `sha256`. */
export const changePlugins = (environmentId: EnvironmentId, action: PluginAction) =>
  enqueue(environmentId, async (isCurrent) => {
    const plugins = await requestPlugins(environmentId, action).catch(async (cause: unknown) => {
      // The machine may have refused because what this window shows is out of date.
      if (isCurrent()) await look(environmentId, isCurrent);
      throw cause;
    });
    if (!isCurrent()) return;
    setEnvironment(environmentId, { plugins, error: null });
    const recorded =
      action.action === "enable" || action.action === "uninstall"
        ? writeApproval(
            pluginKey(environmentId, action.id),
            action.action === "enable" ? action.sha256 : null,
          )
        : null;
    reconcile(environmentId, plugins);
    await recorded;
  });

/** Confirms contents another client already enabled, which needs no change on the machine. */
export const approvePlugin = (environmentId: EnvironmentId, pluginId: string, hash: string) =>
  enqueue(environmentId, async (isCurrent) => {
    await writeApproval(pluginKey(environmentId, pluginId), hash);
    if (isCurrent()) await look(environmentId, isCurrent);
  });

export function reportPanelError(key: string, cause: unknown) {
  const instance = usePluginStore.getState().instances[key];
  if (instance) setInstance(key, { ...instance, error: pluginErrorText(cause) });
}

/** Loads each machine's plugins once it connects, and looks again when the user returns. */
export function startPlugins() {
  let connected: ReadonlyArray<EnvironmentId> = [];
  appAtomRegistry.subscribe(
    environmentSummaries.connectedEnvironmentIdsAtom,
    (next) => {
      for (const environmentId of next) {
        if (!connected.includes(environmentId)) void refreshPlugins(environmentId);
      }
      connected = next;
    },
    { immediate: true },
  );
  appAtomRegistry.subscribe(environmentSummaries.environmentIdsAtom, (known) => {
    for (const environmentId of queues.keys())
      if (!known.includes(environmentId)) forget(environmentId);
  });
  new MutationObserver(readPanelsAgain).observe(document.documentElement, {
    attributeFilter: ["lang"],
  });
  const looking = new Set<EnvironmentId>();
  window.addEventListener("focus", () => {
    for (const environmentId of connected) {
      if (looking.has(environmentId)) continue;
      looking.add(environmentId);
      void refreshPlugins(environmentId).finally(() => looking.delete(environmentId));
    }
  });
}
