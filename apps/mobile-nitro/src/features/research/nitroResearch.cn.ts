import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { waitForResearchThread } from "@t3tools/client-runtime/state/research-threads";
import { toggleThreadGroupCollapse } from "@t3tools/client-runtime/state/thread-groups";
import { COMPOSER_CONTEXT_MAX_RECORDS } from "@t3tools/contracts/composerContext";

import { createResearchActions } from "@t3tools/client-runtime/mobile-research/actions";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import {
  keyOf,
  researchCollapseId,
  researchMenu,
  researchRoles,
  type Thread,
} from "@t3tools/client-runtime/mobile-research/threads";
import { currentLocale, m } from "../../i18n/messages.ts";
import {
  activeNavigationRouteAtom,
  chatsTab,
  openAppLink,
  openTabDetail,
} from "../../navigation/rootNavigation.ts";
import { randomUUID } from "../../platform/native.ts";
import {
  addComposerDraftRecord,
  readComposerDraft,
  waitForComposerDraftsLoaded,
} from "../../state/composerDrafts.ts";
import { readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { researchListedAtom } from "../../state/researchVisibility.cn.ts";
import { environmentOperateScopesAtom } from "../../state/threadList.ts";
import {
  composerSettingsAtom,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { alert, showToast } from "../../ui/uikit.ts";
import { queueComposerDraft } from "../thread/Composer.tsx";

const readThreads = () => appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
const readListed = () => appAtomRegistry.get(researchListedAtom);

/** 菜单打开时才算，列表里的行不用为它订阅。 */
export const readResearchMenu = (thread: Thread) =>
  researchMenu(
    thread,
    researchRoles(readThreads(), readListed()).get(keyOf(thread)),
    researchCopy(currentLocale()),
  );

export function toggleResearch(mainKey: string) {
  void savePreferences({
    threadListToggledGroups: toggleThreadGroupCollapse(
      readPreferences().threadListToggledGroups,
      "active",
      researchCollapseId(mainKey),
    ),
  });
}

const shownPage = () => {
  const { name, threadRef } = appAtomRegistry.get(activeNavigationRouteAtom);
  return JSON.stringify([name, threadRef?.environmentId, threadRef?.threadId]);
};

const NOTICE_MS = 6_000;

export const researchActions = createResearchActions({
  registry: appAtomRegistry,
  commands: threadEnvironment,
  copy: () => researchCopy(currentLocale()),
  messages: () => m,
  newId: randomUUID,
  canOperate: (environmentId) =>
    appAtomRegistry.get(environmentOperateScopesAtom).get(environmentId)?.canOperate === true,
  threads: readThreads,
  listed: readListed,
  waitForThread: (ref, ready) =>
    waitForResearchThread(appAtomRegistry, environmentThreadShells.threadShellAtom(ref), ready),
  pickedRuntimeMode: async (ref) => appAtomRegistry.get(composerSettingsAtom(ref)).runtimeMode,
  watchPage: () => {
    const shown = shownPage();
    return () => shownPage() === shown;
  },
  open: ({ environmentId, threadId }) => openAppLink({ kind: "thread", environmentId, threadId }),
  pick: ({ kind, threadRef }) =>
    openTabDetail(chatsTab(), "ResearchThreads", {
      kind,
      environmentId: threadRef.environmentId,
      threadId: threadRef.threadId,
    }),
  expand: (mainKey) => {
    const id = researchCollapseId(mainKey);
    void savePreferences({
      threadListToggledGroups: readPreferences().threadListToggledGroups.filter(
        (key) => key !== id,
      ),
    });
  },
  readDraft: async (ref) => {
    await waitForComposerDraftsLoaded();
    return readComposerDraft(scopedThreadKey(ref));
  },
  appendDraft: (ref, addition, records) => {
    const key = scopedThreadKey(ref);
    const draft = readComposerDraft(key);
    const ids = new Set([...draft.records, ...records].map((record) => record.contextId));
    if (ids.size > COMPOSER_CONTEXT_MAX_RECORDS) return false;
    for (const record of records) addComposerDraftRecord(key, record);
    queueComposerDraft(ref, `${draft.text}${addition}`, "append");
    return true;
  },
  notify: (message, action) => {
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const hide = showToast({
      message,
      actionTitle: action?.label ?? "",
      onAction: () => {
        clearTimeout(expiry);
        action?.run();
      },
      onDismiss: () => clearTimeout(expiry),
    });
    expiry = setTimeout(hide, NOTICE_MS);
  },
  alert,
});
