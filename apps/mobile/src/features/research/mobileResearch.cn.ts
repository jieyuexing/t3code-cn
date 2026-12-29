import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { waitForResearchThread } from "@t3tools/client-runtime/state/research-threads";
import { toggleThreadGroupCollapse } from "@t3tools/client-runtime/state/thread-groups";
import * as Atom from "effect/reactivity/Atom";
import { getLocale, getMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { saveMobilePreferences } from "../../state/preferences";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import {
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { watchShownPage } from "../threads/threadForkNavigation";
import {
  createResearchActions,
  type ResearchHost,
} from "@t3tools/client-runtime/mobile-research/actions";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import {
  researchCollapseId,
  type ResearchRequest,
  researchRoles,
  type ThreadRef,
} from "@t3tools/client-runtime/mobile-research/threads";

export interface ResearchNotice {
  readonly message: string;
  readonly action?: Parameters<ResearchHost["notify"]>[1];
}

export const researchRequestAtom = Atom.make<ResearchRequest | null>(null).pipe(Atom.keepAlive);
export const researchNoticeAtom = Atom.make<ResearchNotice | null>(null).pipe(Atom.keepAlive);

export const researchRolesAtom = Atom.make((get) =>
  researchRoles(
    get(environmentThreadShells.threadShellsAtom),
    get(environmentThreadShells.navigationThreadShellsAtom),
  ),
);

const NOTICE_MS = 6_000;
// 弹层是独立的原生窗口，开着时提示在它下面；要停久的提示留到关掉弹层后还能点。
const LINGERING_NOTICE_MS = 15_000;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

export function dismissResearchNotice() {
  clearTimeout(noticeTimer);
  appAtomRegistry.set(researchNoticeAtom, null);
}

const draftKeyOf = (ref: ThreadRef) => scopedThreadKey(ref);

export function toggleResearch(mainKey: string) {
  void saveMobilePreferences.run(appAtomRegistry, {
    transform: (current) => ({
      threadListToggledGroups: toggleThreadGroupCollapse(
        current.threadListToggledGroups ?? [],
        "active",
        researchCollapseId(mainKey),
      ),
    }),
  });
}

export const researchActions = createResearchActions({
  registry: appAtomRegistry,
  commands: threadEnvironment,
  copy: async () => researchCopy(getLocale(), await getMessages()),
  messages: () => getMessages(),
  newId: uuidv4,
  canOperate: (environmentId) =>
    appAtomRegistry.get(threadRowPermissionsAtom).get(environmentId)?.canOperateThread === true,
  threads: () => appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
  listed: () => appAtomRegistry.get(environmentThreadShells.navigationThreadShellsAtom),
  waitForThread: (ref, ready) =>
    waitForResearchThread(appAtomRegistry, environmentThreadShells.threadShellAtom(ref), ready),
  pickedRuntimeMode: async (ref) => {
    await waitForComposerDraftsLoaded();
    return getComposerDraftSnapshot(draftKeyOf(ref)).runtimeMode;
  },
  watchPage: watchShownPage,
  open: ({ environmentId, threadId }) => {
    if (!rootNavigationRef.isReady()) return;
    rootNavigationRef.dispatch(
      selectWorkspaceDetail({ name: "Thread", params: { environmentId, threadId } }),
    );
  },
  pick: (request) => appAtomRegistry.set(researchRequestAtom, request),
  expand: (mainKey) => {
    const id = researchCollapseId(mainKey);
    void saveMobilePreferences.run(appAtomRegistry, {
      transform: (current) => ({
        threadListToggledGroups: (current.threadListToggledGroups ?? []).filter(
          (key) => key !== id,
        ),
      }),
    });
  },
  readDraft: async (ref) => {
    await waitForComposerDraftsLoaded();
    const draft = getComposerDraftSnapshot(draftKeyOf(ref));
    return { text: draft.text, records: draft.context?.records ?? [] };
  },
  appendDraft: (ref, text, records) => {
    const key = draftKeyOf(ref);
    const draft = getComposerDraftSnapshot(key).text;
    return insertComposerDraftContext(
      key,
      { text, context: { version: 1, records } },
      { text: draft, start: draft.length, end: draft.length },
    );
  },
  notify: (message, action) => {
    clearTimeout(noticeTimer);
    appAtomRegistry.set(researchNoticeAtom, { message, action });
    noticeTimer = setTimeout(
      dismissResearchNotice,
      action?.lingers ? LINGERING_NOTICE_MS : NOTICE_MS,
    );
  },
  alert: (title, message) => Dialog.alert(title, message),
});
