// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the terminal server, terminal list, environment identity and list client are the stubbed boundaries; the test must never reach a real host, a real terminal or the local SSH config.
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { getTerminalLabel, nextTerminalId } from "@t3tools/shared/terminalLabels";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "~/components/ui/sidebar";
import "~/index.css";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "~/terminalUiStateStore";
import { render } from "../../../test/render";
import { SshSidebarPanel } from "./SshSidebarPanel";
import { sshSessionKey } from "./ssh.logic";
import { useSshStore } from "./sshStore.cn";

type Result = { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown };

const control = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const control = {
    known: null as null | ReadonlyArray<unknown>,
    deniedScope: null as string | null,
    launches: [] as Array<string>,
    writes: [] as Array<{ terminalId: string; data: string }>,
    close: vi.fn(),
    open: (async () => ({ _tag: "Success" })) as () => Promise<unknown>,
    write: (async () => ({ _tag: "Success" })) as () => Promise<unknown>,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setKnown(statuses: Record<string, string> | null) {
      control.known =
        statuses === null
          ? null
          : Object.entries(statuses).map(([terminalId, status]) => ({
              target: { environmentId: "env-local", threadId: "thread-1", terminalId },
              state: { status },
            }));
      for (const listener of listeners) listener();
    },
  };
  return control;
});

const environmentId = EnvironmentId.make("env-local");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const otherThreadRef = { environmentId, threadId: ThreadId.make("thread-2") };
const host = (alias: string, source: "ssh-config" | "known-hosts" = "ssh-config") => ({
  alias,
  hostname: `${alias}.example.test`,
  username: null,
  port: null,
  source,
});
const discovered = [
  host("alpha"),
  host("build-box"),
  host("gamma"),
  host("known", "known-hosts"),
  host("10.0.0.5"),
];
const list = vi.fn();
const hostButton = (alias: string) => new RegExp(`^${alias} ${alias}\\.example\\.test`);

vi.mock("~/state/primaryEnvironment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/primaryEnvironment")>()),
  localEnvironmentIdAtom: Atom.make("env-local"),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: (_environmentId: unknown, scope: string) => control.deniedScope !== scope,
}));
vi.mock("~/state/terminalSessions", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await importOriginal<typeof import("~/state/terminalSessions")>()),
    useKnownTerminalSessions: () => useSyncExternalStore(control.subscribe, () => control.known),
  };
});
vi.mock("~/components/terminal/useThreadTerminalActions", () => ({
  useThreadTerminalActions: () => ({
    canWrite: () => true,
    allocateTerminalId: () => nextTerminalId(drawerIds()),
    closeTerminalSession: control.close,
    launchTerminal: ({
      place,
      terminalId = nextTerminalId(drawerIds()),
    }: {
      place: (terminalId: string) => void;
      terminalId?: string;
    }) => {
      place(terminalId);
      control.launches.push(terminalId);
      return { terminalId, result: control.open() as Promise<Result> };
    },
    writeToTerminal: async (terminalId: string, data: string, onBlocked: () => void) => {
      control.writes.push({ terminalId, data });
      const result = (await control.write()) as Result | null;
      if (result === null) onBlocked();
      return result;
    },
  }),
}));
vi.mock("./sshListClient.cn", () => ({ listSshDirectory: (...args: unknown[]) => list(...args) }));

function panel(ref = threadRef) {
  return (
    <SidebarProvider>
      <SshSidebarPanel threadRef={ref} />
    </SidebarProvider>
  );
}

const drawerIds = () =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  ).terminalIds;

function replaceWithLocalTerminal(id: string) {
  const ui = useTerminalUiStateStore.getState();
  ui.closeTerminal(threadRef, id);
  const local = nextTerminalId(drawerIds());
  ui.ensureTerminal(threadRef, local, { open: true });
  control.setKnown({ [local]: "running" });
  expect(getTerminalLabel(local)).toBe(getTerminalLabel(id));
  return local;
}

const activeTerminalId = () =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  ).activeTerminalId;

/** Fresh stores and a stub desktop bridge for one test; dispose removes the bridge. */
function setup(): Disposable {
  control.launches = [];
  control.writes = [];
  control.deniedScope = null;
  control.close.mockReset();
  control.open = async () => ({ _tag: "Success" });
  control.write = async () => ({ _tag: "Success" });
  control.setKnown(null);
  list.mockReset();
  Reflect.set(window, "desktopBridge", {
    discoverSshHosts: async () => discovered,
    getLocalEnvironmentBootstraps: () => [],
  });
  useSshStore.setState({ open: true, favorites: ["gamma"], sessionsByKey: {} });
  useTerminalUiStateStore.setState({ terminalUiStateByThreadKey: {} });
  useTerminalUiStateStore.getState().ensureTerminal(threadRef, "default", { open: true });
  return { [Symbol.dispose]: () => void Reflect.deleteProperty(window, "desktopBridge") };
}

it("lists only explicit ssh-config aliases, connects on click and reports a running terminal honestly", async () => {
  using _setup = setup();
  await using screen = await render(panel());

  const hosts = screen.getByRole("list", { name: "Hosts" });
  await expect.element(hosts.getByRole("listitem")).toHaveLength(3);
  await expect
    .element(hosts.getByRole("listitem").first())
    .toHaveTextContent("gammagamma.example.test");
  expect(screen.container.textContent).not.toContain("known.example");
  expect(screen.container.textContent).not.toContain("10.0.0.5");
  expect(control.launches).toEqual([]);

  await userEvent.type(screen.getByRole("searchbox", { name: "Search hosts" }), "build");
  await expect.element(hosts.getByRole("listitem")).toHaveLength(1);
  await userEvent.click(hosts.getByRole("button", { name: hostButton("build-box") }));

  await expect.element(screen.getByText("Starting")).toBeVisible();
  expect(control.writes).toHaveLength(1);
  expect(control.writes[0]?.data).toContain("exec ssh -- build-box");
  expect(list).not.toHaveBeenCalled();

  list.mockResolvedValue({
    ok: true,
    listing: { path: "/home/dev", entries: [], truncated: false },
  });
  control.setKnown({ [control.launches[0]!]: "running" });
  await expect.element(screen.getByText("Terminal running", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("已连接");
  await vi.waitFor(() =>
    expect(list).toHaveBeenCalledExactlyOnceWith(
      environmentId,
      "build-box",
      undefined,
      expect.any(AbortSignal),
    ),
  );
  expect(control.close).not.toHaveBeenCalled();
});

it("browses lazily, explains a failed first read and retries from the refresh button", async () => {
  using _setup = setup();
  list.mockResolvedValueOnce({ ok: false, message: "Host key verification failed." });
  await using screen = await render(panel());
  await userEvent.click(
    screen.getByRole("list", { name: "Hosts" }).getByRole("button", { name: hostButton("alpha") }),
  );
  control.setKnown({ [control.launches[0]!]: "running" });

  await expect.element(screen.getByText("Host key verification failed.")).toBeVisible();
  await expect.element(screen.getByText(/On first connect, confirm the fingerprint/)).toBeVisible();

  list.mockImplementation(async (_env, _alias, path?: string) =>
    path === undefined
      ? {
          ok: true,
          listing: {
            path: "/home/dev",
            entries: [
              { name: "src", kind: "directory" },
              { name: "locked", kind: "directory" },
              { name: "notes.txt", kind: "file" },
            ],
            truncated: true,
          },
        }
      : path === "/home/dev/src"
        ? {
            ok: true,
            listing: { path, entries: [{ name: "main.ts", kind: "file" }], truncated: false },
          }
        : { ok: false, message: "权限不足" },
  );
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await expect.element(screen.getByText("notes.txt")).toBeVisible();
  await expect.element(screen.getByText("Showing some entries")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: /src/ }));
  await expect.element(screen.getByText("main.ts")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /locked/ }));
  await expect.element(screen.getByText("权限不足")).toBeVisible();
});

it("follows the drawer's active terminal and never presents a plain terminal as remote", async () => {
  using _setup = setup();
  list.mockResolvedValue({
    ok: true,
    listing: { path: "/home/dev", entries: [], truncated: false },
  });
  await using screen = await render(panel());
  const hosts = screen.getByRole("list", { name: "Hosts" });

  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));
  await userEvent.click(hosts.getByRole("button", { name: hostButton("gamma") }));
  control.setKnown({ [control.launches[0]!]: "running", [control.launches[1]!]: "running" });
  await vi.waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(
      environmentId,
      "gamma",
      undefined,
      expect.any(AbortSignal),
    ),
  );
  expect(activeTerminalId()).toBe(control.launches[1]!);

  useTerminalUiStateStore.getState().setActiveTerminal(threadRef, control.launches[0]!);
  await vi.waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(
      environmentId,
      "alpha",
      undefined,
      expect.any(AbortSignal),
    ),
  );
  await expect
    .element(hosts.getByRole("button", { name: hostButton("alpha") }))
    .toHaveAttribute("aria-current", "true");

  const callsBeforePlain = list.mock.calls.length;
  useTerminalUiStateStore.getState().setActiveTerminal(threadRef, "default");
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-testid=ssh-file-tree]")).toBeNull(),
  );
  expect(screen.container.querySelector("[aria-current=true]")).toBeNull();
  expect(screen.container.textContent).not.toContain("Terminal running");
  expect(list.mock.calls).toHaveLength(callsBeforePlain);

  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));
  expect(control.launches).toHaveLength(2);
  expect(control.launches[0]).not.toBe(control.launches[1]);
  expect(activeTerminalId()).toBe(control.launches[0]!);
  await expect.element(screen.getByTestId("ssh-file-tree")).toBeVisible();

  await screen.rerender(panel(otherThreadRef));
  expect(screen.container.querySelector("[data-testid=ssh-file-tree]")).toBeNull();
  expect(screen.container.querySelector("[aria-current=true]")).toBeNull();
  expect(control.close).not.toHaveBeenCalled();
});

it("shows an ended terminal as ended and reconnects on a new terminal without touching the old one", async () => {
  using _setup = setup();
  await using screen = await render(panel());
  const hosts = screen.getByRole("list", { name: "Hosts" });
  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));
  control.setKnown({ [control.launches[0]!]: "exited" });

  await expect
    .element(screen.getByText("The SSH terminal for alpha ended. Click the host to reconnect."))
    .toBeVisible();
  expect(screen.container.querySelector("[data-testid=ssh-file-tree]")).toBeNull();
  expect(list).not.toHaveBeenCalled();

  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));
  expect(control.launches).toHaveLength(2);
  expect(control.launches[0]).not.toBe(control.launches[1]);
  await expect.element(screen.getByText("Starting")).toBeVisible();
  expect(control.close).not.toHaveBeenCalled();
});

it("keeps a session whose terminal status is missing or late instead of replacing it", async () => {
  using _setup = setup();
  await using screen = await render(panel());
  const hosts = screen.getByRole("list", { name: "Hosts" });
  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));

  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));
  control.setKnown({});
  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));

  expect(control.launches).toHaveLength(1);
  expect(control.close).not.toHaveBeenCalled();
});

it("never stays launching: an interrupted start ends, a failed open leaves no phantom terminal", async () => {
  using _setup = setup();
  await using screen = await render(panel());
  const hosts = screen.getByRole("list", { name: "Hosts" });

  control.open = async () => ({ _tag: "Failure", cause: Cause.interrupt() });
  await userEvent.click(hosts.getByRole("button", { name: hostButton("alpha") }));
  await expect.element(screen.getByText("Connection interrupted.")).toBeVisible();
  await expect.element(screen.getByText("Ended", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Starting");

  control.open = async () => ({ _tag: "Failure", cause: Cause.fail("boom") });
  await userEvent.click(hosts.getByRole("button", { name: hostButton("gamma") }));
  await expect.element(screen.getByText("Could not open terminal.")).toBeVisible();
  expect(
    selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    ).terminalIds,
  ).not.toContain(control.launches[1]);

  control.open = async () => ({ _tag: "Success" });
  control.write = async () => null;
  await userEvent.click(hosts.getByRole("button", { name: hostButton("build-box") }));
  await expect.element(screen.getByText("Terminal write denied.")).toBeVisible();
  expect(control.close).not.toHaveBeenCalled();
});

it("returns to the thread list from the active S1 button", async () => {
  using _setup = setup();
  await using screen = await render(panel());
  await userEvent.click(screen.getByRole("button", { name: "Back to threads" }));
  expect(useSshStore.getState().open).toBe(false);
});

it("needs terminal read and operate access before offering any host", async () => {
  using _setup = setup();
  control.deniedScope = AuthTerminalReadScope;
  await using screen = await render(panel());
  await expect
    .element(screen.getByText("Terminal read and operate permissions are required."))
    .toBeVisible();
  expect(screen.container.querySelector("[role=list]")).toBeNull();
  expect(control.launches).toEqual([]);
});

it("does not type into a terminal that was closed or replaced while it was opening", async () => {
  using _setup = setup();
  list.mockResolvedValue({
    ok: true,
    listing: { path: "/home/dev", entries: [], truncated: false },
  });
  let finishOpen: (result: Result) => void = () => {};
  control.open = () => new Promise((resolve) => (finishOpen = resolve));
  await using screen = await render(panel());
  await userEvent.click(
    screen.getByRole("list", { name: "Hosts" }).getByRole("button", { name: hostButton("alpha") }),
  );
  replaceWithLocalTerminal(control.launches[0]!);
  finishOpen({ _tag: "Success" });

  await vi.waitFor(() =>
    expect(
      useSshStore.getState().sessionsByKey[sshSessionKey(environmentId, threadRef.threadId)]?.[
        control.launches[0]!
      ]?.phase,
    ).toBe("failed"),
  );
  expect(control.writes).toEqual([]);
  expect(control.close).not.toHaveBeenCalled();
});

it("keeps a reused terminal number local after closing SSH while the panel is hidden", async () => {
  using _setup = setup();
  list.mockResolvedValue({
    ok: true,
    listing: { path: "/home/dev", entries: [], truncated: false },
  });
  await using screen = await render(panel());
  const alpha = () => screen.getByRole("button", { name: hostButton("alpha") });
  await userEvent.click(alpha());
  const original = activeTerminalId();
  control.setKnown({ [original]: "running" });
  await expect.element(screen.getByTestId("ssh-file-tree")).toBeVisible();
  await screen.rerender(<div />);
  const local = replaceWithLocalTerminal(original);
  list.mockClear();
  await screen.rerender(panel());
  await expect.element(alpha()).toBeVisible();
  expect(screen.container.querySelector("[aria-current=true]")).toBeNull();
  expect(screen.container.querySelector("[data-testid=ssh-file-tree]")).toBeNull();
  expect(list).not.toHaveBeenCalled();
  await userEvent.click(alpha());
  expect(control.launches).toHaveLength(2);
  expect(activeTerminalId()).not.toBe(local);
  expect(control.writes.map((write) => write.terminalId)).not.toContain(local);
});
