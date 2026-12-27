import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { researchLinks } from "@t3tools/client-runtime/state/research-threads";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";

import { readThreadShell, readThreadShells } from "~/state/entities";
import { readEnvironmentProviders } from "~/state/environments";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import { keyOf, type Thread } from "./researchFlow.cn";

/**
 * 网页没有计划模式的开关，平时发送一律用默认模式。只有研究线，以及主会话发出的研究汇总，
 * 沿用会话自己的计划模式；主会话之后的普通消息照旧回到默认模式，不会卡在计划模式里。
 */
export function researchSendMode(input: {
  readonly thread: Thread | null;
  readonly threads: readonly Thread[];
  readonly references: readonly ThreadContextRecord[];
  readonly provider: Pick<ServerProvider, "showInteractionModeToggle"> | undefined;
}): ProviderInteractionMode {
  const { thread, references, provider } = input;
  if (thread?.interactionMode !== "plan" || provider?.showInteractionModeToggle === false) {
    return DEFAULT_INTERACTION_MODE;
  }
  const links = researchLinks(input.threads);
  const key = keyOf(thread);
  const summarizes = references.some((reference) => {
    const main = links.get(scopedThreadKey(reference));
    return main !== undefined && keyOf(main) === key;
  });
  return links.has(key) || summarizes ? "plan" : DEFAULT_INTERACTION_MODE;
}

/** 发送这一刻的模式；`instanceId` 是这条消息要用的供应商，不传就是会话自己的。 */
export function readSendMode(
  ref: ScopedThreadRef,
  instanceId?: ProviderInstanceId,
  references: readonly ThreadContextRecord[] = [],
): ProviderInteractionMode {
  const thread = readThreadShell(ref);
  const provider = instanceId ?? thread?.modelSelection.instanceId;
  return researchSendMode({
    thread,
    threads: readThreadShells(),
    references,
    provider: readEnvironmentProviders(ref.environmentId)?.find(
      (candidate) => candidate.instanceId === provider,
    ),
  });
}
