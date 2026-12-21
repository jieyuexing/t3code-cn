import { describe, expect, it } from "vite-plus/test";

import {
  arrangeSshHosts,
  isSafeSshAlias,
  isSshTerminalReusable,
  joinSshPath,
  parseSshListing,
  sshConnectCommand,
  sshSessionKey,
  sshTerminalState,
} from "./ssh.logic";

const host = (alias: string, source: "ssh-config" | "known-hosts" = "ssh-config") => ({
  alias,
  hostname: `${alias}.example.test`,
  username: null,
  port: null,
  source,
});

describe("isSafeSshAlias", () => {
  it("accepts plain host aliases", () => {
    for (const alias of ["dev", "dev-1", "build.box_2", "A1", "10.0.0", "1.2.3.256", "host.1"]) {
      expect(isSafeSshAlias(alias)).toBe(true);
    }
  });

  it("rejects options, metacharacters and blanks", () => {
    for (const alias of [
      "",
      "-oProxyCommand=x",
      "a;b",
      "a b",
      "a$(id)",
      "a`id`",
      "a\nb",
      "a|b",
      "user@host",
      "a".repeat(65),
      "10.0.0.5",
      "255.255.255.255",
      "::1",
    ]) {
      expect(isSafeSshAlias(alias)).toBe(false);
    }
  });
});

describe("sshConnectCommand", () => {
  it("builds one exec line for an explicit ssh-config alias and nothing otherwise", () => {
    expect(sshConnectCommand(host("dev"))).toBe("exec ssh -- dev");
    expect(sshConnectCommand(host("-oProxyCommand=x"))).toBeNull();
    expect(sshConnectCommand(host("a;rm -rf ~"))).toBeNull();
  });

  it("refuses known-hosts entries and IP addresses", () => {
    expect(sshConnectCommand(host("dev", "known-hosts"))).toBeNull();
    expect(sshConnectCommand(host("10.0.0.5"))).toBeNull();
  });
});

describe("joinSshPath", () => {
  it("joins under root, drive roots and nested directories without doubling slashes", () => {
    expect(joinSshPath("/", "etc")).toBe("/etc");
    expect(joinSshPath("/C:/", "Users")).toBe("/C:/Users");
    expect(joinSshPath("/home/dev", "src")).toBe("/home/dev/src");
  });
});

describe("sshSessionKey", () => {
  it("keeps environments and threads apart", () => {
    expect(sshSessionKey("env-a", "t1")).not.toBe(sshSessionKey("env-b", "t1"));
    expect(sshSessionKey("env-a", "t1")).not.toBe(sshSessionKey("env-a", "t2"));
    expect(sshSessionKey("a", "b:c")).not.toBe(sshSessionKey("a:b", "c"));
  });
});

describe("parseSshListing", () => {
  it("parses a valid listing", () => {
    expect(
      parseSshListing({
        path: "/home/dev",
        entries: [
          { name: "src", kind: "directory" },
          { name: "a.txt", kind: "file" },
        ],
        truncated: true,
      }),
    ).toEqual({
      path: "/home/dev",
      entries: [
        { name: "src", kind: "directory" },
        { name: "a.txt", kind: "file" },
      ],
      truncated: true,
    });
  });

  it("rejects relative paths, unknown kinds and names that escape the directory", () => {
    expect(parseSshListing({ path: "home", entries: [], truncated: false })).toBeNull();
    expect(
      parseSshListing({ path: "/h", entries: [{ name: "x", kind: "socket" }], truncated: false }),
    ).toBeNull();
    expect(
      parseSshListing({
        path: "/h",
        entries: [{ name: "../x", kind: "file" }],
        truncated: false,
      }),
    ).toBeNull();
    for (const name of [".", ".."]) {
      expect(
        parseSshListing({ path: "/h", entries: [{ name, kind: "directory" }], truncated: false }),
      ).toBeNull();
    }
    expect(parseSshListing(null)).toBeNull();
    expect(parseSshListing({ path: "/h" })).toBeNull();
  });
});

describe("arrangeSshHosts", () => {
  it("puts favorites first and keeps only explicit non-IP ssh-config aliases", () => {
    const arranged = arrangeSshHosts(
      [
        host("a"),
        host("b"),
        host("-bad"),
        host("c"),
        host("known", "known-hosts"),
        host("10.0.0.5"),
      ],
      ["c", "b"],
    );
    expect(arranged.map((item) => item.alias)).toEqual(["b", "c", "a"]);
  });
});

describe("sshTerminalState", () => {
  it("never reports a login as done: a running terminal is only running", () => {
    expect(sshTerminalState("ready", "running")).toBe("running");
    expect(sshTerminalState("ready", "starting")).toBe("starting");
    expect(sshTerminalState("ready", null)).toBe("starting");
    expect(sshTerminalState("launching", "running")).toBe("starting");
    for (const status of ["exited", "error", "closed"] as const) {
      expect(sshTerminalState("ready", status)).toBe("ended");
    }
    expect(sshTerminalState("failed", "running")).toBe("ended");
  });
});

describe("isSshTerminalReusable", () => {
  it("keeps sessions whose status is unknown and drops only ended or failed ones", () => {
    expect(isSshTerminalReusable("ready", null)).toBe(true);
    expect(isSshTerminalReusable("ready", "running")).toBe(true);
    expect(isSshTerminalReusable("launching", null)).toBe(true);
    expect(isSshTerminalReusable("ready", "exited")).toBe(false);
    expect(isSshTerminalReusable("failed", "running")).toBe(false);
  });
});
