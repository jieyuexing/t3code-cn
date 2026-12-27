import { describe, expect, it } from "vite-plus/test";

import {
  advanceVpnTraffic,
  EMPTY_VPN_TRAFFIC,
  forgetVpnFlows,
  MAX_SEEN_VPN_FLOWS,
  pauseVpnTraffic,
  type VpnFlow,
  type VpnSample,
} from "./vpnTraffic.logic.cn";

const sample = (at: number, rxBytes: number, txBytes = 0, adapters = "tap"): VpnSample => ({
  at,
  adapters,
  rxBytes,
  txBytes,
});
const flow = (localPort: number): VpnFlow => ({
  source: "gateway",
  localAddress: "10.8.0.2",
  localPort,
  remoteAddress: "10.20.0.1",
  remotePort: 443,
  process: "tailscaled",
  startedAt: 1,
});
const run = (samples: ReadonlyArray<VpnSample | null>) =>
  samples.reduce((state, next, index) => advanceVpnTraffic(state, next, index), EMPTY_VPN_TRAFFIC);

describe("advanceVpnTraffic", () => {
  it("measures a rate only between two comparable samples", () => {
    expect(run([sample(0, 100)])).toMatchObject({ phase: "sampling", rate: null });
    expect(run([sample(0, 100), sample(2_000, 2_100, 500)])).toMatchObject({
      phase: "live",
      rate: { down: 1_000, up: 250 },
      totals: { down: 2_100, up: 500 },
    });
    expect(run([sample(0, 100), sample(2_000, 100)]).rate).toEqual({ down: 0, up: 0 });
    expect(run([sample(0, 100), sample(2_000, 40)])).toMatchObject({ phase: "reset", rate: null });
    expect(run([sample(0, 100), sample(2_000, 900, 0, "other")]).rate).toBeNull();
    expect(run([sample(0, 100), sample(60_000, 900)]).rate).toBeNull();
    expect(run([sample(0, 100), sample(2_000, 2_100), sample(2_000, 2_100)]).rate?.down).toBe(
      1_000,
    );
  });

  it("drops the rate and calls nothing established once a sample stops confirming it", () => {
    const live = run([sample(0, 100), { ...sample(2_000, 2_100), flows: [flow(1)] }]);
    expect(live.baseline).toEqual(sample(2_000, 2_100));
    for (const stale of [
      advanceVpnTraffic(live, sample(4_000, 0, 0, ""), 2),
      advanceVpnTraffic(live, null, 2),
      pauseVpnTraffic(live),
    ]) {
      expect(stale.flows.map((entry) => entry.open)).toEqual([false]);
    }
    expect(forgetVpnFlows(live)).toMatchObject({ flows: [], serverChecked: null });
    expect(advanceVpnTraffic(live, sample(4_000, 0, 0, ""), 2)).toMatchObject({
      phase: "down",
      rate: null,
      totals: null,
    });
    const failed = advanceVpnTraffic(live, null, 2);
    expect(failed).toMatchObject({ phase: "failed", rate: null });
    expect(advanceVpnTraffic(failed, sample(6_000, 9_000), 3).rate).toBeNull();
    expect(pauseVpnTraffic(live)).toMatchObject({ rate: null, baseline: null });
  });

  it("lists each connection once, marks the ones that are gone, and stays bounded", () => {
    let state = advanceVpnTraffic(EMPTY_VPN_TRAFFIC, { ...sample(0, 0), flows: [flow(1)] }, 10);
    state = advanceVpnTraffic(state, { ...sample(2_000, 0), flows: [flow(2)] }, 20);
    state = advanceVpnTraffic(state, { ...sample(4_000, 0), flows: [flow(2)] }, 30);
    expect(state.flows.map((entry) => [entry.localPort, entry.open, entry.seenAt])).toEqual([
      [2, true, 30],
      [1, false, 10],
    ]);
    // A counters-only sample says nothing about connections.
    expect(advanceVpnTraffic(state, sample(6_000, 0), 40).flows).toBe(state.flows);
    const many = Array.from({ length: 40 }, (_, index) => flow(index + 10));
    expect(advanceVpnTraffic(state, { ...sample(6_000, 0), flows: many }, 40).flows).toHaveLength(
      MAX_SEEN_VPN_FLOWS,
    );
  });
});
