// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the point is which atom the real module hands the list filter; only the connection's data sources are stood in.
// fork: nitro 的主列表不看「录屏时隐藏带标签的会话」，研究线的候选、子会话和挂载提示要看。
import { appAtomRegistry } from "./registry.ts";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  v2ShellSnapshot,
  v2ThreadShell,
} from "../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import { environmentCatalog } from "./environments.ts";
import { researchListedAtom } from "./researchVisibility.cn.ts";
import { serverEnvironment } from "./server.ts";
import { threadEnvironment } from "./threads.ts";

const sources = vi.hoisted(() => async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    Atom,
    family: <A>(initial: () => A) =>
      Atom.family((_key: string) => Atom.make<A>(initial()).pipe(Atom.keepAlive)),
  };
});

vi.mock("./environments.ts", async () => {
  const { Atom, family } = await sources();
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }).pipe(Atom.keepAlive),
    },
    environmentPresentations: { connectionPhaseAtom: family(() => "connected") },
    environmentShell: {
      stateValueAtom: family(() => ({ status: "live", removedAt: new Map() })),
    },
  };
});
vi.mock("./server.ts", async () => {
  const { family } = await sources();
  return {
    serverEnvironment: {
      hiddenThreadTagsAtom: family<ReadonlyArray<string> | null>(() => null),
      threadGroupsEnabledAtom: family(() => true),
    },
  };
});
vi.mock("./threads.ts", async () => {
  const { Atom, family } = await sources();
  const { createEnvironmentThreadShellAtoms } =
    await import("@t3tools/client-runtime/state/threads");
  const { environmentCatalog, environmentPresentations, environmentShell } =
    await import("./environments.ts");
  const snapshotAtom = family(() => null);
  const familyAtom = family(() => null);
  const never = Atom.make(null);
  return {
    threadEnvironment: { snapshotAtom },
    threadFamilies: { familyAtom },
    environmentThreadShells: createEnvironmentThreadShellAtoms({
      catalogValueAtom: environmentCatalog.catalogValueAtom,
      connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
      snapshotAtom: snapshotAtom as never,
      shellStateAtom: environmentShell.stateValueAtom,
      threadFamilyAtom: familyAtom as never,
      hiddenThreadTagsAtom: () => never,
      threadGroupsEnabledAtom: () => Atom.make(true),
    }),
  };
});

const environmentId = EnvironmentId.make("environment-privacy");
const thread = (id: string, tags: ReadonlyArray<string>) => ({
  ...v2ThreadShell,
  id: ThreadId.make(id),
  title: id,
  tags: [...tags],
});

// The stand-ins above are plain writable atoms.
const set = <A>(atom: unknown, value: A) => appAtomRegistry.set(atom as Atom.Writable<A, A>, value);

describe("child thread candidates while recording", () => {
  it("leave out an old record the hidden tags cover, and keep the ordinary one", () => {
    set(environmentCatalog.catalogValueAtom, {
      isReady: true,
      entries: new Map([
        [environmentId, { target: { environmentId, label: "Mac" }, enabled: true }],
      ]),
    });
    set(serverEnvironment.hiddenThreadTagsAtom(environmentId), ["ETECH"]);
    set(threadEnvironment.snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [thread("ordinary", []), thread("hidden-old-record", ["ETECH"])],
    });

    const titles = () => appAtomRegistry.get(researchListedAtom).map((entry) => entry.title);
    expect(titles()).toEqual(["ordinary"]);

    set(serverEnvironment.hiddenThreadTagsAtom(environmentId), null);
    expect(titles().toSorted()).toEqual(["hidden-old-record", "ordinary"]);
  });
});
