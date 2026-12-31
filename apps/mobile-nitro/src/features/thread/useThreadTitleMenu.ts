import { threadGroupLeadMenuItem } from "@t3tools/client-runtime/state/thread-groups";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { researchCopy } from "@t3tools/client-runtime/mobile-research/copy";
import { useLocale, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScopeDenied } from "../../state/server.ts";
import { useNowAfter, useThreadListNow } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { alert, chooseOption } from "../../ui/uikit.ts";
import * as Actions from "../home/threadListActions.ts";
import { setThreadGroupLead } from "../home/threadGroupActions.ts";
import { readResearchMenu, researchActions } from "../research/nitroResearch.cn";

export function useThreadTitleMenu(
  environmentId: EnvironmentId,
  thread: EnvironmentThreadShell | null,
  openNotes: () => void,
) {
  const m = useMessages();
  const locale = useLocale();
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  if (!thread) return undefined;
  const notes = { id: "thread-notes", title: m(msg("Thread notes")) };
  const notesOnly = {
    items: [{ ...notes, group: "thread", on: false }],
    onSelect: (id: string) => {
      if (id === notes.id) openNotes();
    },
  };
  const menu = threadTitleActions(thread, now);
  if (!menu || denied || !config) return notesOnly;
  const pin = {
    id: menu.pin,
    title:
      menu.pin === "pinThread"
        ? m(msg({ context: "verb, thread action" })`Pin`)
        : m(msg({ context: "verb, thread action" })`Unpin`),
  };
  const settle = {
    id: "settleThread",
    title: m(msg({ context: "verb, thread action" })`Settle`),
  };
  const primary = {
    id: menu.primary,
    title:
      menu.primary === "unsnoozeThread"
        ? m(msg("Wake thread"))
        : menu.primary === "unsettleThread"
          ? m(msg({ context: "verb, thread action" })`Un-settle`)
          : settle.title,
  };
  const snooze = { id: "snooze", title: m(msg("Snooze until")) };
  const research = { id: "research", title: researchCopy(locale).menu };
  const lead =
    config.settings.threadGroupsEnabled && config.environment.capabilities.threadGroupLead
      ? threadGroupLeadMenuItem(thread, m)
      : undefined;
  const items = [
    notes,
    pin,
    ...(menu.snooze ? [snooze] : []),
    primary,
    ...(menu.settleSnoozed ? [settle] : []),
    ...(lead ? [lead] : []),
    ...(readResearchMenu(thread).length > 0 ? [research] : []),
  ];
  return {
    items: items.map(({ id, title }) => ({ id, title, group: "thread", on: false })),
    onSelect: async (id: string) => {
      if (id === notes.id) return openNotes();
      if (id === pin.id) return void Actions[pin.id](thread);
      if (id === primary.id) return void Actions[primary.id](thread);
      if (id === settle.id) return void Actions.settleThread(thread);
      if (lead && id === lead.id) return void setThreadGroupLead(thread, lead.id === "group:lead");
      if (id === research.id) {
        const choices = readResearchMenu(thread).filter((item) => !item.disabled);
        const picked = await chooseOption(
          research.title,
          choices.map(({ title }) => ({ title, selected: false })),
        );
        const choice = choices[picked];
        if (choice) researchActions.run(choice.action, thread);
        return;
      }
      if (id !== snooze.id || !menu.snooze) return;
      const choices = threadTitleSnoozes(new Date(), config.settings.snoozePresets, m);
      const index = await chooseOption(snooze.title, [
        ...choices.map(({ title, subtitle }) => ({
          title: [title, subtitle].filter(Boolean).join(" · "),
          selected: false,
        })),
        { title: m(msg({ context: "custom snooze time" })`Custom…`), selected: false },
      ]);
      const preset = choices[index];
      const until = index === choices.length ? await Actions.chooseCustomSnooze() : preset?.pick();
      if (!until) {
        if (preset)
          alert(
            m(msg("Could not snooze thread")),
            m(msg("That snooze time has passed. Choose another time.")),
          );
        return;
      }
      // Another client can schedule recovery while the picker is open.
      const current = appAtomRegistry.get(
        environmentThreadShells.threadShellAtom({ environmentId, threadId: thread.id }),
      );
      const live = current && threadTitleActions(current, new Date().toISOString());
      if (!current || !live || live.primary === "unsnoozeThread") {
        alert(m(msg("Could not snooze thread")), m(msg("This action is unavailable.")));
        return;
      }
      await Actions.snoozeThread(current, until);
    },
  };
}
