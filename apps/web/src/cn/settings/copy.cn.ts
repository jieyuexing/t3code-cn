import { useGT, select } from "gt-react";

import type { HakenStatus } from "../../browser/study/browserStudyStore.cn";

interface CnSettingsCopy {
  readonly on: string;
  readonly off: string;
  readonly loading: string;
  readonly unreachable: string;
  readonly desktopOnly: string;

  readonly turnSpeedTitle: string;
  readonly turnSpeedDescription: string;
  readonly liveStepDigestTitle: string;
  readonly liveStepDigestDescription: string;

  readonly promptSuggestionsNote: string;
  readonly advisorSectionTitle: string;
  readonly advisorSwitchTitle: string;
  readonly advisorSwitchDescription: string;
  readonly advisorSwitchSaveFailed: string;
  readonly idleCompactionAntigravityNote: string;

  readonly dispatchSectionTitle: string;
  readonly dispatchBalancerTitle: string;
  readonly dispatchBalancerDescription: (bridgeFile: string) => string;
  readonly dispatchNotConfigured: string;
  readonly dispatchConfigTitle: string;
  readonly dispatchConfigMissing: string;
  readonly dispatchLeadTitle: string;
  readonly dispatchLeadDescription: (tiers: string) => string;
  readonly dispatchLeadUnknown: string;
  readonly multiDeviceTitle: string;
  readonly multiDeviceDescription: (respects: boolean | null, clientOn: boolean) => string;
  readonly dispatchEventsNote: string;

  readonly studyTitle: string;
  readonly studyDescription: string;
  readonly studyBlockedTitle: string;
  readonly studyBlockedEmpty: string;
  readonly studyBlockedRemove: (host: string) => string;
  readonly extensionsTitle: string;
  readonly violentmonkey: (loaded: boolean) => string;
  readonly haken: (status: HakenStatus | null) => string;
  readonly translateScripts: (kiss: boolean, x: boolean) => string;

  readonly checkpointsTitle: string;
  readonly checkpointsOn: string;
  readonly checkpointsOff: string;
}

export function useCnSettingsCopy(): CnSettingsCopy {
  const gt = useGT();
  return {
    on: gt({ context: "setting enabled" })`On`,
    off: gt({ context: "setting disabled" })`Off`,
    loading: gt({ context: "fork settings loading" })`Loading…`,
    unreachable: gt`Could not read this from the server.`,
    desktopOnly: gt({
      context: "fork setting available on desktop",
    })`Available in the desktop app.`,

    turnSpeedTitle: gt`Show turn speed`,
    turnSpeedDescription: gt`Show the measured output speed under each finished reply and in the thread details card.`,
    liveStepDigestTitle: gt`Summarize steps while working`,
    liveStepDigestDescription: gt`Under a running turn without a todo list, tally the tool calls since the last message, such as “Ran 2 commands”.`,

    promptSuggestionsNote: gt`This turns each provider's own next-prompt prediction on or off. The context advisor has its own switch under Assistant. The composer's quick replies show while either one is on; Tab fills the first one.`,
    advisorSectionTitle: gt`Context advisor`,
    advisorSwitchTitle: gt`Run the context advisor`,
    advisorSwitchDescription: gt`After every finished turn, a tier-1 model reads the conversation and suggests next steps as quick replies in the composer. Each run uses quota. While it runs, it replaces each provider's own prediction.`,
    advisorSwitchSaveFailed: gt`Could not save the switch.`,
    idleCompactionAntigravityNote: gt`Antigravity threads follow this too: unless it is Never, an idle Antigravity thread over 200,000 tokens is sent /compact 55–60 minutes after its last run, without asking when you return.`,

    dispatchSectionTitle: gt`Dispatch and quota`,
    dispatchBalancerTitle: gt`Model balancing`,
    dispatchBalancerDescription: (bridgeFile) =>
      gt`Moves delegate_task and scheduled task targets to models with quota left, and checks dispatch tiers. Read from ${{ bridgeFile }}, written by universe render.`,
    dispatchNotConfigured: gt`Not configured`,
    dispatchConfigTitle: gt`Dispatch policy`,
    dispatchConfigMissing: gt`No dispatch policy file.`,
    dispatchLeadTitle: gt`Who may dispatch`,
    dispatchLeadDescription: (tiers) =>
      gt`Only threads on ${{ tiers }} models may call delegate_task, t3_thread_launch, or create_threads.`,
    dispatchLeadUnknown: gt`No lead tier in the policy, so every thread may dispatch.`,
    multiDeviceTitle: gt`Spread across machines`,
    multiDeviceDescription: (respects, clientOn) =>
      respects === null
        ? gt`Off in the dispatch policy.`
        : respects
          ? gt`Follows the Load balancing switch in Connections, which is ${select({ enabled: clientOn ? "on" : "off" }, { on: "on", off: "off", other: "" })}.`
          : gt`Runs regardless of the Load balancing switch in Connections.`,
    dispatchEventsNote: gt`Why a dispatch was refused or moved shows only in that tool call's result; it is not kept here.`,

    studyTitle: gt`Look up words while browsing`,
    studyDescription: gt`Select an English word or phrase in the browser to look it up and save it. Press ⌥E with text selected or a text field focused to write it in English.`,
    studyBlockedTitle: gt`Sites without lookup`,
    studyBlockedEmpty: gt`None. Turn lookup off for a site from the browser's AI menu.`,
    studyBlockedRemove: (host) => gt`Look up words on ${{ host }} again`,
    extensionsTitle: gt`Userscripts and browser translation`,
    violentmonkey: (loaded) =>
      loaded
        ? gt`Violentmonkey is loaded in browser tabs.`
        : gt`Violentmonkey is not loaded in browser tabs yet.`,
    haken: (status) =>
      status === "ok"
        ? gt`Browser lookup is available.`
        : status === "haken_missing"
          ? gt`Browser lookup is unavailable on this machine.`
          : status === "haken_outdated"
            ? gt`The local version does not support browser lookup.`
            : gt`Browser lookup has not been checked yet.`,
    translateScripts: (kiss, x) =>
      gt`Translation userscripts: kiss-translator ${select({ kissState: kiss ? "served" : "missing" }, { served: "served", missing: "missing", other: "" })}, X translator ${select({ xState: x ? "served" : "missing" }, { served: "served", missing: "missing", other: "" })}.`,
    checkpointsTitle: gt`Checkpoints`,
    checkpointsOn: gt`On. Each turn records a Git checkpoint for reverting and per-turn diffs.`,
    checkpointsOff: gt`Off: this checkout's t3.json sets disableCheckpoints, so reverting to an earlier turn and per-turn diffs are unavailable. Edit the file to change it.`,
  };
}
