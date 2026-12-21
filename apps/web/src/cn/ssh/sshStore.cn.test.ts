import { beforeEach, expect, it } from "vite-plus/test";

import { useSshStore } from "./sshStore.cn";

const launching = { alias: "alpha", phase: "launching", error: null } as const;

beforeEach(() => useSshStore.setState({ sessionsByKey: {} }));

it("settles a launching session once and ignores later stale results", () => {
  const { setSession, settleSession } = useSshStore.getState();
  setSession("k", "t1", launching);
  settleSession("k", "t1", { phase: "failed", error: "连接被中断。" });
  settleSession("k", "t1", { phase: "ready", error: null });
  expect(useSshStore.getState().sessionsByKey.k?.t1).toEqual({
    alias: "alpha",
    phase: "failed",
    error: "连接被中断。",
  });
});

it("keeps a reconnect on its own terminal when an older one settles late", () => {
  const { setSession, settleSession } = useSshStore.getState();
  setSession("k", "t1", launching);
  setSession("k", "t2", launching);
  settleSession("k", "t2", { phase: "ready", error: null });
  settleSession("k", "t1", { phase: "failed", error: "无法启动 SSH。" });
  const sessions = useSshStore.getState().sessionsByKey.k;
  expect(sessions?.t2?.phase).toBe("ready");
  expect(sessions?.t1?.phase).toBe("failed");
});

it("ignores results for dropped sessions and keeps threads apart", () => {
  const { setSession, settleSession, dropSessions } = useSshStore.getState();
  setSession("a", "t1", launching);
  setSession("b", "t1", launching);
  dropSessions("a", () => false);
  settleSession("a", "t1", { phase: "ready", error: null });
  const { sessionsByKey } = useSshStore.getState();
  expect(sessionsByKey.a).toEqual({});
  expect(sessionsByKey.b?.t1?.phase).toBe("launching");
});
