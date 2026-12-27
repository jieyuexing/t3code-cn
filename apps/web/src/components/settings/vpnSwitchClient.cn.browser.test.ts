// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): only the connection snapshot is stubbed; a live one would need a real server, and the request and ticket code under test stays real.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import { readVpnConfigured, readVpnTraffic, sendVpnAction } from "./vpnSwitchClient.cn";

const BASE = "https://executor.example.test";
const TARGET = EnvironmentId.make("vpn-target");

// Only the connection snapshot is stood in for; ticket minting and the requests are the real code.
vi.mock("~/state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/session")>();
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      preparedConnectionValueAtom: Atom.family((environmentId: string) =>
        Atom.make(
          Option.some({
            environmentId,
            httpBaseUrl: "https://executor.example.test",
            httpAuthorization: environmentId.startsWith("bearer")
              ? { _tag: "Bearer" as const, token: "test-token" }
              : null,
          }),
        ),
      ),
    },
  };
});

interface Seen {
  readonly path: string;
  readonly ticket: string | null;
  readonly credentials: RequestCredentials | undefined;
  readonly body: unknown;
}

const json = (status: number, body: object) => Response.json(body, { status });

/** Stands in for the network until disposed, recording the VPN requests and counting tickets. */
function network(answer: (request: Seen) => Response, denyRenewal = false) {
  const originalFetch = globalThis.fetch;
  const seen: Seen[] = [];
  let tickets = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.startsWith("/api/auth/websocket-ticket")) {
      tickets += 1;
      if (denyRenewal && tickets > 1) return json(403, {});
      return json(200, { ticket: `ticket-${tickets}`, expiresAt: "2099-01-01T00:00:00.000Z" });
    }
    // The runtime's own discovery requests are not this client's.
    if (!url.pathname.endsWith("/host/vpn")) return json(404, {});
    const request: Seen = {
      path: `${url.origin}${url.pathname}`,
      ticket: url.searchParams.get("wsTicket"),
      credentials: init?.credentials,
      body: JSON.parse(String(init?.body ?? "null")),
    };
    seen.push(request);
    return answer(request);
  };
  return {
    seen,
    tickets: () => tickets,
    [Symbol.dispose]: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

describe("vpnSwitchClient", () => {
  it("reaches the registered route with cookies for every action", async () => {
    const executor = EnvironmentId.make("cookie-executor");
    using net = network(() => json(200, { configured: true, state: "connected", sample: null }));

    await readVpnConfigured(executor, TARGET);
    await sendVpnAction(executor, TARGET, "status");
    await sendVpnAction(executor, TARGET, "on");
    await sendVpnAction(executor, TARGET, "off");
    await readVpnTraffic(executor, TARGET, false);
    await readVpnTraffic(executor, TARGET, true);

    expect(net.seen).toEqual(
      ["configured", "status", "on", "off", "traffic", "flows"].map((action) => ({
        path: `${BASE}/api/cn/host/vpn`,
        ticket: null,
        credentials: "include",
        body: { environmentId: TARGET, action },
      })),
    );
    expect(net.tickets()).toBe(0);
  });

  it("revokes flow access if the server refuses to issue a new ticket", async () => {
    using net = network(() => json(401, {}), true);
    expect(await readVpnTraffic(EnvironmentId.make("bearer-denied"), TARGET, true)).toBe("revoked");
    expect(net.seen).toHaveLength(1);
  });

  it("revokes flow access if the renewed request never reaches the server", async () => {
    using net = network(({ ticket }) => {
      if (ticket === "ticket-1") return json(401, {});
      throw new TypeError("offline");
    });
    expect(await readVpnTraffic(EnvironmentId.make("bearer-offline"), TARGET, true)).toBe(
      "revoked",
    );
    expect(net.tickets()).toBe(2);
  });

  it("sends a ticket on a bearer connection and renews it once after a 401", async () => {
    const executor = EnvironmentId.make("bearer-executor");
    using net = network((request) =>
      request.ticket === "ticket-1"
        ? json(401, {})
        : json(200, { state: "connected", autoConnect: true, authFailures: 0 }),
    );

    const reply = await sendVpnAction(executor, TARGET, "status");

    expect(reply.ok).toBe(true);
    expect(net.seen.map(({ path, ticket, credentials }) => [path, ticket, credentials])).toEqual([
      [`${BASE}/api/cn/host/vpn`, "ticket-1", "same-origin"],
      [`${BASE}/api/cn/host/vpn`, "ticket-2", "same-origin"],
    ]);
  });
});
