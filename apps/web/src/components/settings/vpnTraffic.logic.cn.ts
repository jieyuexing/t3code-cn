export interface VpnFlow {
  readonly source: "gateway" | "server";
  readonly localAddress: string;
  readonly localPort: number;
  readonly remoteAddress: string;
  readonly remotePort: number;
  readonly process: string | null;
  readonly startedAt: number | null;
}

export interface VpnSample {
  readonly at: number;
  readonly adapters: string;
  readonly rxBytes: number;
  readonly txBytes: number;
  readonly flows?: ReadonlyArray<VpnFlow>;
  readonly serverChecked?: boolean;
}

export interface SeenVpnFlow extends VpnFlow {
  readonly key: string;
  /** This browser's clock, when a sample last contained the connection. */
  readonly seenAt: number;
  /** Whether the latest sample that listed connections still had it. */
  readonly open: boolean;
}

/** All that is kept of a sample to measure the next rate from. */
type VpnBaseline = Pick<VpnSample, "at" | "adapters" | "rxBytes" | "txBytes">;

export interface VpnTrafficState {
  readonly phase: "sampling" | "live" | "reset" | "down" | "failed";
  readonly baseline: VpnBaseline | null;
  readonly rate: { readonly down: number; readonly up: number } | null;
  readonly totals: { readonly down: number; readonly up: number } | null;
  readonly flows: ReadonlyArray<SeenVpnFlow>;
  readonly serverChecked: boolean | null;
}

export const MAX_SEEN_VPN_FLOWS = 20;
/** Samples closer than this make a rate that is mostly noise. */
const MIN_INTERVAL_MS = 1_000;
/** Samples further apart than this are not one measurement. */
const MAX_INTERVAL_MS = 30_000;

export const EMPTY_VPN_TRAFFIC: VpnTrafficState = {
  phase: "sampling",
  baseline: null,
  rate: null,
  totals: null,
  flows: [],
  serverChecked: null,
};

/** Connections that no sample is confirming are no longer shown as established. */
const closeVpnFlows = (flows: ReadonlyArray<SeenVpnFlow>) =>
  flows.map((flow) => ({ ...flow, open: false }));

/** Forgets the rate while nothing is being sampled; the connections seen stay, as past ones. */
export function pauseVpnTraffic(state: VpnTrafficState): VpnTrafficState {
  return {
    ...state,
    phase: "sampling",
    baseline: null,
    rate: null,
    flows: closeVpnFlows(state.flows),
  };
}

/** Drops the connections when their list is closed. */
export function forgetVpnFlows(state: VpnTrafficState): VpnTrafficState {
  return { ...state, flows: [], serverChecked: null };
}

export function advanceVpnTraffic(
  state: VpnTrafficState,
  sample: VpnSample | null,
  now: number,
): VpnTrafficState {
  if (sample === null) return { ...pauseVpnTraffic(state), phase: "failed" };
  if (sample.adapters === "") {
    return {
      phase: "down",
      baseline: null,
      rate: null,
      totals: null,
      flows: closeVpnFlows(state.flows),
      serverChecked: null,
    };
  }
  const flows = sample.flows ? mergeVpnFlows(state.flows, sample.flows, now) : state.flows;
  const serverChecked = sample.serverChecked ?? state.serverChecked;
  const totals = { down: sample.rxBytes, up: sample.txBytes };
  const { at, adapters, rxBytes, txBytes } = sample;
  const next = {
    ...state,
    baseline: { at, adapters, rxBytes, txBytes },
    totals,
    flows,
    serverChecked,
  };
  const baseline = state.baseline;
  if (baseline === null || baseline.adapters !== sample.adapters) {
    return { ...next, phase: "sampling", rate: null };
  }
  if (sample.rxBytes < baseline.rxBytes || sample.txBytes < baseline.txBytes) {
    return { ...next, phase: "reset", rate: null };
  }
  const elapsed = sample.at - baseline.at;
  if (elapsed >= 0 && elapsed < MIN_INTERVAL_MS) return { ...state, flows, serverChecked };
  if (elapsed < 0 || elapsed > MAX_INTERVAL_MS) return { ...next, phase: "sampling", rate: null };
  return {
    ...next,
    phase: "live",
    rate: {
      down: ((sample.rxBytes - baseline.rxBytes) * 1_000) / elapsed,
      up: ((sample.txBytes - baseline.txBytes) * 1_000) / elapsed,
    },
  };
}

function mergeVpnFlows(
  seen: ReadonlyArray<SeenVpnFlow>,
  current: ReadonlyArray<VpnFlow>,
  now: number,
): ReadonlyArray<SeenVpnFlow> {
  const merged = new Map(closeVpnFlows(seen).map((flow) => [flow.key, flow]));
  for (const flow of current) {
    const key = [
      flow.source,
      flow.localAddress,
      flow.localPort,
      flow.remoteAddress,
      flow.remotePort,
      flow.startedAt,
    ].join("|");
    merged.set(key, { ...flow, key, seenAt: now, open: true });
  }
  return Array.from(merged.values())
    .sort(
      (left, right) =>
        Number(right.open) - Number(left.open) ||
        right.seenAt - left.seenAt ||
        (right.startedAt ?? 0) - (left.startedAt ?? 0),
    )
    .slice(0, MAX_SEEN_VPN_FLOWS);
}
