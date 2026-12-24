import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { type ServerConfig } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import { withRouteFileUploadBytes } from "./server.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const VIDEO_BYTES = 60 * 1024 * 1024;

const config = (maxUploadBytes: number, tailscalePeer?: true) =>
  ({
    environment: {
      capabilities: {
        fileAttachments: { maxUploadBytes, ...(tailscalePeer ? { tailscalePeer } : {}) },
      },
    },
  }) as unknown as ServerConfig;

const connection = (
  target: PreparedConnection["target"],
  httpBaseUrl: string,
): PreparedConnection => ({
  environmentId: ENVIRONMENT_ID,
  label: "M3",
  httpBaseUrl,
  socketUrl: httpBaseUrl.replace(/^http/, "ws"),
  httpAuthorization: null,
  target,
});

const bearer = (httpBaseUrl: string) =>
  connection(
    new BearerConnectionTarget({ environmentId: ENVIRONMENT_ID, label: "M3", connectionId: "c" }),
    httpBaseUrl,
  );

const limit = (value: ServerConfig, prepared: PreparedConnection | null) =>
  withRouteFileUploadBytes(value, prepared).environment.capabilities.fileAttachments
    ?.maxUploadBytes;

describe("mobile route upload limit (cn)", () => {
  it("keeps the 2 GB offer for a 60 MB video on loopback, LAN and Tailscale routes", () => {
    const offer = config(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
    for (const url of [
      "https://m3max.tail1234.ts.net/",
      "http://100.101.102.103:3773/",
      "http://127.0.0.1:3773/",
      "http://192.168.1.10:3773/",
      "http://m3:3773/",
    ]) {
      expect(limit(offer, bearer(url))).toBe(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
      expect(limit(offer, bearer(url))).toBeGreaterThan(VIDEO_BYTES);
    }
    const primary = connection(
      new PrimaryConnectionTarget({
        environmentId: ENVIRONMENT_ID,
        label: "M3",
        httpBaseUrl: "https://m3max.tail1234.ts.net/",
        wsBaseUrl: "wss://m3max.tail1234.ts.net/",
      }),
      "https://m3max.tail1234.ts.net/",
    );
    expect(limit(offer, primary)).toBe(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
    // A custom domain counts only when the server saw a Tailscale peer.
    expect(
      limit(
        config(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES, true),
        bearer("https://m3.example.com/"),
      ),
    ).toBe(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
  });

  it("cuts a 60 MB video back to 50 MB off a direct route", () => {
    const offer = config(PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
    const relay = connection(
      new RelayConnectionTarget({ environmentId: ENVIRONMENT_ID, label: "M3" }),
      "http://127.0.0.1:3773/",
    );
    for (const prepared of [relay, bearer("https://m3.example.com/"), null]) {
      expect(limit(offer, prepared)).toBe(PROVIDER_SEND_TURN_MAX_FILE_BYTES);
      expect(limit(offer, prepared)).toBeLessThan(VIDEO_BYTES);
    }
    // The server's own 50 MB offer to a forwarded request stays authoritative.
    expect(
      limit(config(PROVIDER_SEND_TURN_MAX_FILE_BYTES), bearer("https://m3max.tail1234.ts.net/")),
    ).toBe(PROVIDER_SEND_TURN_MAX_FILE_BYTES);
  });
});
