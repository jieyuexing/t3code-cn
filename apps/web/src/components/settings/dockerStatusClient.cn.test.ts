import type { DeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import { expect, it, vi } from "vite-plus/test";

import { requestDockerStatus } from "./dockerStatusClient.cn";

const access: DeviceHubAccess = {
  httpBase: "https://remote.example/api/cn",
  wsBase: "wss://remote.example/api/cn",
  query: { wsTicket: "fixture" },
  credentials: false,
};

it("uses the selected environment and its ticket for a bodyless POST", async () => {
  const result = {
    status: "ok",
    source: "wsl",
    containers: [{ name: "api", image: "example/api:v1", status: "Up 2 hours" }],
  };
  using fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(result));
  const { signal } = new AbortController();
  await expect(requestDockerStatus(access, signal)).resolves.toEqual({ kind: "result", result });
  expect(fetch.mock.calls).toEqual([
    [
      "https://remote.example/api/cn/docker/ps?wsTicket=fixture",
      { method: "POST", credentials: "omit", redirect: "error", signal },
    ],
  ]);
});

it.each([
  [401, "expired"],
  [403, "forbidden"],
  [404, "unsupported"],
  [504, "timeout"],
  [503, "error"],
] as const)("reports HTTP %i as %s in one attempt", async (status, kind) => {
  using fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status }));
  const cookieAccess = { ...access, query: {}, credentials: true };
  await expect(requestDockerStatus(cookieAccess, new AbortController().signal)).resolves.toEqual({
    kind,
  });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://remote.example/api/cn/docker/ps",
    expect.objectContaining({ credentials: "include" }),
  );
});

it("distinguishes an empty Docker result from a malformed successful response", async () => {
  const empty = { status: "ok", source: "local", containers: [] };
  using _fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(empty))
    .mockResolvedValueOnce(Response.json({ ...empty, containers: [{ name: "invalid" }] }));
  const { signal } = new AbortController();
  await expect(requestDockerStatus(access, signal)).resolves.toEqual({
    kind: "result",
    result: empty,
  });
  await expect(requestDockerStatus(access, signal)).resolves.toEqual({ kind: "invalid" });
});
