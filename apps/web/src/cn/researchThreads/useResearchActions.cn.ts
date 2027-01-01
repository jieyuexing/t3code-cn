import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  researchLinks,
  waitForResearchThread,
} from "@t3tools/client-runtime/state/research-threads";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShells, readVisibleThreadShells } from "~/state/entities";
import { readEnvironmentScope } from "~/state/session";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { useResearchCopy } from "./copy.cn";
import { openResearchDialog } from "./researchDialog.cn";
import {
  createResearch,
  type Failure,
  keyOf,
  linkResearch,
  refOf,
  type ResearchHost,
  summarizeResearch,
  type Thread,
} from "./researchFlow.cn";
import { type ResearchMenuId, type ResearchMenuItems, researchMenuItems } from "./researchMenu.cn";

// 同一主会话同时只新建一条，连点菜单不会多出空会话。
const creating = new Set<string>();

async function createOnce(mainKey: string, create: () => Promise<void>) {
  if (creating.has(mainKey)) return;
  creating.add(mainKey);
  try {
    await create();
  } finally {
    creating.delete(mainKey);
  }
}

export function useResearchActions() {
  const m = useMessages();
  const copy = useResearchCopy();
  const router = useRouter();
  const sendCreate = useOrchestrationCommand(threadEnvironment.createResearch, {
    reportFailure: false,
  });
  const readBrief = useAtomCommand(threadEnvironment.readResearchBrief, { reportFailure: false });
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, { reportFailure: false });

  const fail = (title: string, failure?: Failure, hint?: string) => {
    if (failure && isAtomCommandInterrupted(failure)) return;
    const reason = failure && thrownErrorMessage(squashAtomCommandFailure(failure), m);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: [hint, reason].filter(Boolean).join("\n") || copy.unknownError,
      }),
    );
  };

  const open = (ref: ScopedThreadRef) =>
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });

  const host: ResearchHost = {
    copy,
    threads: readThreadShells,
    visible: readVisibleThreadShells,
    canOperate: (id) => readEnvironmentScope(id, AuthOrchestrationOperateScope),
    draftRuntimeMode: (ref) =>
      useComposerDraftStore.getState().getComposerDraft(ref)?.runtimeMode ?? null,
    readBrief,
    createResearch: sendCreate,
    setTag,
    waitForThread: (ref, ready) =>
      waitForResearchThread(appAtomRegistry, environmentThreadShells.threadShellAtom(ref), ready),
    fail,
    created: (target) => {
      if (target === null) {
        toastManager.add({ type: "info", title: copy.createdUnseen });
        return;
      }
      open(target);
    },
    linked: (title, _mainKey, undo) => {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title,
          actionProps: { children: copy.undo, onClick: () => void undo() },
        }),
      );
    },
  };

  const create = async (mainRef: ScopedThreadRef, start: "inherit" | "brief" | "blank") =>
    createOnce(scopedThreadKey(mainRef), () => createResearch(host, mainRef, start));

  const link = (children: readonly Thread[], main: Thread | null) =>
    linkResearch(host, children.map(refOf), main && refOf(main));

  const summarize = (mainRef: ScopedThreadRef, picked: ReadonlySet<string>) => {
    if (!summarizeResearch(host, mainRef, picked)) return false;
    open(mainRef);
    toastManager.add({ type: "success", title: copy.summaryDrafted });
    return true;
  };

  const run = (action: ResearchMenuId, thread: Thread) => {
    switch (action) {
      case "research:view": {
        if (!readVisibleThreadShells().some((other) => keyOf(other) === keyOf(thread))) {
          return fail(copy.listChanged);
        }
        const ref = refOf(thread);
        useRightPanelStore.getState().open(ref, "subagents");
        return open(ref);
      }
      case "research:inherit":
      case "research:brief":
      case "research:blank":
        return void create(refOf(thread), action.slice("research:".length) as "inherit");
      case "research:add":
        return openResearchDialog({ kind: "add", threadRef: refOf(thread) });
      case "research:attach":
        return openResearchDialog({ kind: "attach", threadRef: refOf(thread) });
      case "research:summary":
        return openResearchDialog({ kind: "summary", threadRef: refOf(thread) });
      case "research:open-main": {
        const main = researchLinks(readThreadShells()).get(keyOf(thread));
        const shown =
          main && readVisibleThreadShells().some((other) => keyOf(other) === keyOf(main));
        if (shown) return open(refOf(main));
        return fail(copy.listChanged);
      }
      case "research:unlink":
        return void link([thread], null);
      case "research":
        return;
    }
  };

  return {
    menuItems: (thread: Thread): ResearchMenuItems =>
      researchMenuItems(thread, readThreadShells(), readVisibleThreadShells(), copy),
    run,
    link,
    summarize,
    open,
    copy,
  };
}
