import { withoutResearchHidden } from "@t3tools/client-runtime/mobile-research/threads";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog, environmentPresentations, environmentShell } from "./environments.ts";
import { serverEnvironment } from "./server.ts";
import { environmentThreadShells, threadEnvironment, threadFamilies } from "./threads.ts";

const filteredThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  shellStateAtom: environmentShell.stateValueAtom,
  threadFamilyAtom: threadFamilies.familyAtom,
  hiddenThreadTagsAtom: serverEnvironment.hiddenThreadTagsAtom,
  threadGroupsEnabledAtom: serverEnvironment.threadGroupsEnabledAtom,
});

/**
 * 服务端按标签隐藏的会话。nitro 的列表不看这个设置，但研究线会把标题和内容带进草稿，
 * 所以研究的嵌套、菜单、候选和提交都按这里排除。
 */
export const researchHiddenKeysAtom = filteredThreadShells.hiddenThreadKeysAtom;

export const researchListedAtom = Atom.make((get) =>
  withoutResearchHidden(
    get(environmentThreadShells.navigationThreadShellsAtom),
    get(researchHiddenKeysAtom),
  ),
);
