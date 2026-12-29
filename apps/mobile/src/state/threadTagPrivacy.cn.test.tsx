// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the point is which atom the real mobile wiring hands the list filter; only the connection's data sources are stood in.
// fork: 标签功能退役后，手机各列表仍按「录屏时隐藏带标签的会话」过滤旧记录。
import { RegistryContext } from "@effect/atom-react";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import {
  initialResearchPicks,
  researchSheet,
} from "@t3tools/client-runtime/mobile-research/threads";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  v2ShellSnapshot,
  v2ThreadShell,
} from "../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { environmentCatalog } from "../connection/catalog";
import { useArchivedThreadSnapshots } from "../features/archive/useArchivedThreadSnapshots";
import { appAtomRegistry } from "./atom-registry";
import { orchestrationEnvironment } from "./orchestration";
import { serverEnvironment } from "./server";
import {
  environmentThreadShells,
  searchThreadShellsAtom,
  steadyNavigationThreadShellsAtom,
  threadEnvironment,
} from "./threads";

const sources = vi.hoisted(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return async () => {
    const Atom = await import("effect/reactivity/Atom");
    return {
      Atom,
      family: <A,>(initial: () => A) =>
        Atom.family((_key: string) => Atom.make<A>(initial()).pipe(Atom.keepAlive)),
    };
  };
});

vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../connection/catalog", async () => {
  const { Atom, family } = await sources();
  const { initial } = await import("effect/reactivity/AsyncResult");
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }).pipe(Atom.keepAlive),
      stateAtom: family(() => initial()),
    },
  };
});
vi.mock("./server", async () => {
  const { family } = await sources();
  return {
    serverEnvironment: {
      hiddenThreadTagsAtom: family<ReadonlyArray<string> | null>(() => null),
      threadGroupsEnabledAtom: family(() => true),
      configValueAtom: family(() => null),
    },
  };
});
vi.mock("./shell", async () => {
  const { family } = await sources();
  return {
    environmentShell: {
      stateAtom: family(() => null),
      stateValueAtom: family(() => ({ status: "live", removedAt: new Map() })),
      commandHistoryAtom: family(() => []),
    },
  };
});
vi.mock("./presentation", async () => {
  const { family } = await sources();
  return { environmentPresentations: { connectionPhaseAtom: family(() => "connected") } };
});
vi.mock("./orchestration", async () => {
  const { Atom } = await sources();
  const { initial } = await import("effect/reactivity/AsyncResult");
  const pages = Atom.family((_environmentId: string) => Atom.make(initial()).pipe(Atom.keepAlive));
  return {
    orchestrationEnvironment: {
      archivedShellSnapshot: ({ environmentId }: { environmentId: string }) => pages(environmentId),
    },
  };
});
vi.mock("./thread-outbox", () => ({ threadOutboxManager: {} }));
vi.mock("./pending-thread-creation", () => ({
  pendingThreadCreationOutcomesAtom: {},
  selectThreadCreationDetail: vi.fn(),
}));
vi.mock("@t3tools/client-runtime/state/threads", async (importOriginal) => {
  const { family } = await sources();
  const snapshotAtom = family(() => null);
  return {
    ...(await importOriginal<object>()),
    createThreadFamilyAtoms: () => ({ familyAtom: family(() => null), snapshotAtom }),
    createOlderSettledThreadAtoms: () => ({}),
    createThreadEnvironmentAtoms: () => ({
      snapshotAtom,
      confirmedSnapshotAtom: snapshotAtom,
      rowActionsAtom: family(() => []),
    }),
    createEnvironmentThreadStateAtoms: () => ({ stateAtom: family(() => null) }),
    createEnvironmentThreadDetailAtoms: () => ({ pendingRequestsAtom: family(() => []) }),
  };
});

const environmentId = EnvironmentId.make("environment-privacy");
const mainId = ThreadId.make("main");
const childTag = researchTagFor(mainId);

function thread(
  id: string,
  tags: ReadonlyArray<string>,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return { ...v2ThreadShell, id: ThreadId.make(id), title: id, tags: [...tags], ...overrides };
}

const hidden = thread("hidden-old-record", ["ETECH"]);
const live = [
  thread("main", []),
  thread("plain-child", [childTag]),
  thread("hidden-child", [childTag, "ETECH"]),
  hidden,
  thread("task-of-hidden", [], {
    lineage: {
      ...v2ThreadShell.lineage,
      parentThreadId: hidden.id,
      relationshipToParent: "subagent",
    },
  }),
];
const archivedAt = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const archived = [
  thread("archived-plain", [], { archivedAt }),
  thread("archived-hidden", ["ETECH"], { archivedAt }),
];

// The stand-ins above are plain writable atoms.
const set = <A,>(atom: unknown, value: A) =>
  appAtomRegistry.set(atom as Atom.Writable<A, A>, value);

function load(hiddenTags: ReadonlyArray<string> | null) {
  set(environmentCatalog.catalogValueAtom, {
    isReady: true,
    entries: new Map([[environmentId, { target: { environmentId, label: "Mac" }, enabled: true }]]),
  });
  set(serverEnvironment.hiddenThreadTagsAtom(environmentId), hiddenTags);
  set(threadEnvironment.snapshotAtom(environmentId), { ...v2ShellSnapshot, threads: live });
  set(
    orchestrationEnvironment.archivedShellSnapshot({ environmentId, input: {} }),
    AsyncResult.success({ ...v2ShellSnapshot, threads: archived }),
  );
}

const titles = (threads: ReadonlyArray<{ readonly title: string }>) =>
  threads.map((entry) => entry.title).toSorted();

const read = () => ({
  all: appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
  listed: appAtomRegistry.get(environmentThreadShells.navigationThreadShellsAtom),
  home: appAtomRegistry.get(steadyNavigationThreadShellsAtom),
  search: appAtomRegistry.get(searchThreadShellsAtom),
});

/** The child thread sheet's rows, from the same two lists the sheet itself reads. */
function childRows(kind: "summary" | "add") {
  const { all, listed } = read();
  const request = { kind, threadRef: { environmentId, threadId: mainId } };
  const sheet = researchSheet({
    request,
    threads: all,
    listed,
    query: "",
    picked: initialResearchPicks(request, all, listed),
    copy: researchCopy("zh-CN"),
  });
  return titles((sheet?.rows ?? []).map((row) => row.thread));
}

function archivedTitles() {
  const seen: string[] = [];
  function Probe() {
    const { snapshots } = useArchivedThreadSnapshots([environmentId]);
    seen.splice(0, seen.length, ...snapshots.flatMap((entry) => titles(entry.snapshot.threads)));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Probe />
      </RegistryContext.Provider>,
    ),
  );
  act(() => root.unmount());
  return seen;
}

describe("threads hidden by tag while recording", () => {
  beforeEach(() => load(["ETECH"]));

  it("stay out of the home, sidebar and search lists", () => {
    const { listed, home, search } = read();
    const shown = ["main", "plain-child"];
    expect({ listed: titles(listed), home: titles(home), search: titles(search) }).toEqual({
      listed: shown,
      home: shown,
      search: shown,
    });
  });

  it("stay out of the child thread sheet and its candidates", () => {
    expect(childRows("summary")).toEqual(["plain-child"]);
    expect(childRows("add")).not.toContain("hidden-old-record");
    expect(childRows("add")).not.toContain("hidden-child");
  });

  it("stay out of the archive", () => {
    expect(archivedTitles()).toEqual(["archived-plain"]);
  });

  it("show again once the setting is off, so the fixtures do tell them apart", () => {
    load(null);
    expect(titles(read().listed)).toContain("hidden-child");
    expect(titles(read().home)).toContain("hidden-old-record");
    expect(childRows("summary")).toEqual(["hidden-child", "plain-child"]);
    expect(archivedTitles()).toEqual(["archived-hidden", "archived-plain"]);
  });
});
