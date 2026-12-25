// oxlint-disable effecttsgo/node-builtin-import -- Drives the real start script from a temporary HOME with a stubbed local service.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { makeDubTtsClient } from "./browserDubTts.cn.ts";

const WAV = Buffer.from(`RIFF\0\0\0\0WAVE${"\0".repeat(40)}`, "latin1");
const homes: Array<string> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const home of homes.splice(0)) NodeFS.rmSync(home, { recursive: true, force: true });
});

/** HOME 里放一个假的 `dub-tts`；假服务在它写出 `up` 之前一律拒绝连接。 */
function setup(script: string | null, reply: () => Response = () => new Response(WAV)) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-cn-dub-"));
  homes.push(home);
  if (script !== null) {
    NodeFS.mkdirSync(NodePath.join(home, ".local/bin"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(home, ".local/bin/dub-tts"),
      `#!/bin/sh\necho "$1" >> "$HOME/starts"\n${script}\n`,
      { mode: 0o755 },
    );
  }
  const signals: Array<AbortSignal> = [];
  const file = (name: string) => NodePath.join(home, name);
  let clock = 0;
  const client = makeDubTtsClient({
    env: { HOME: home, PATH: "/usr/bin:/bin" },
    now: () => clock,
    fetch: async (_url, init) => {
      signals.push(init!.signal!);
      if (NodeFS.existsSync(file("up"))) return reply();
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    },
  });
  return {
    client,
    signals,
    file,
    advance: (ms: number) => (clock += ms),
    starts: () =>
      NodeFS.existsSync(file("starts"))
        ? NodeFS.readFileSync(file("starts"), "utf8").trim().split("\n")
        : [],
  };
}

const request = { timeoutMs: 20_000 };

describe("makeDubTtsClient", () => {
  it("starts the service once for concurrent sentences, then stops asking", async () => {
    const { client, starts } = setup('touch "$HOME/up"');
    const both = await Promise.all([
      client.synthesize("第一句", request),
      client.synthesize("第二句", request),
    ]);
    expect(both).toEqual([
      { ok: true, audio: WAV.toString("base64") },
      { ok: true, audio: WAV.toString("base64") },
    ]);
    expect(await client.synthesize("第三句", request)).toMatchObject({ ok: true });
    expect(starts()).toEqual(["start"]);
  });

  it("cools down after a failed start instead of relaunching per sentence", async () => {
    const { client, starts, advance } = setup("exit 1");
    const failed = { ok: false, status: 503, code: "dub_start_failed" };
    expect(await client.synthesize("一", request)).toMatchObject(failed);
    expect(await client.synthesize("二", request)).toMatchObject(failed);
    expect(starts()).toHaveLength(1);
    advance(60_000);
    expect(await client.synthesize("三", request)).toMatchObject(failed);
    expect(starts()).toHaveLength(2);
  });

  it("reports a missing command as not configured", async () => {
    const { client } = setup(null);
    expect(await client.synthesize("一", request)).toMatchObject({
      ok: false,
      status: 503,
      code: "dub_not_configured",
    });
  });

  it("lets a cancelled sentence leave without killing the shared start", async () => {
    const { client, signals, starts, file } = setup(
      'while [ ! -f "$HOME/release" ]; do sleep 0.05; done; touch "$HOME/up"',
    );
    const cancel = new AbortController();
    const cancelled = client.synthesize("一", { ...request, signal: cancel.signal });
    setImmediate(() => cancel.abort());
    expect(await cancelled).toMatchObject({ ok: false });
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
    const next = client.synthesize("二", request);
    NodeFS.writeFileSync(file("release"), "");
    expect(await next).toMatchObject({ ok: true });
    expect(starts()).toHaveLength(1);
  });

  it("never posts or starts for a sentence cancelled before it began", async () => {
    const { client, signals, starts } = setup('touch "$HOME/up"');
    expect(
      await client.synthesize("一", { ...request, signal: AbortSignal.abort() }),
    ).toMatchObject({ ok: false });
    expect(signals).toHaveLength(0);
    expect(starts()).toHaveLength(0);
  });

  it("makes a new sentence wait for the slot a cancelled one is giving back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const posted: Array<string> = [];
    const client = makeDubTtsClient({
      fetch: (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          const { input } = JSON.parse(String(init!.body)) as { input: string };
          posted.push(input);
          if (input === "当前句") resolve(new Response(WAV));
          else init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
        }),
    });
    const cancel = new AbortController();
    const stale = ["旧一", "旧二"].map((text) =>
      client.synthesize(text, { ...request, signal: cancel.signal }),
    );
    // 新请求可能比旧请求的取消先到。
    const current = client.synthesize("当前句", request);
    await vi.advanceTimersByTimeAsync(50);
    expect(posted).toEqual(["旧一", "旧二"]);
    cancel.abort();
    expect(await current).toMatchObject({ ok: true });
    await Promise.all(stale);
    expect(posted).toEqual(["旧一", "旧二", "当前句"]);
  });

  it("answers busy when no slot frees up, and frees the queue place of a cancelled waiter", async () => {
    const release: Array<() => void> = [];
    const client = makeDubTtsClient({
      slotWaitMs: 20,
      fetch: () =>
        new Promise<Response>((resolve) => release.push(() => resolve(new Response(WAV)))),
    });
    const busy = [client.synthesize("一", request), client.synthesize("二", request)];
    const cancel = new AbortController();
    const waiter = client.synthesize("等待后取消", { ...request, signal: cancel.signal });
    cancel.abort();
    expect(await waiter).toMatchObject({ ok: false });
    expect(await client.synthesize("三", request)).toMatchObject({
      status: 429,
      code: "dub_rate_limited",
    });
    expect(release).toHaveLength(2);
    for (const finish of release.splice(0)) finish();
    await Promise.all(busy);
    const after = [client.synthesize("四", request), client.synthesize("五", request)];
    await vi.waitFor(() => expect(release).toHaveLength(2));
    for (const finish of release.splice(0)) finish();
    await Promise.all(after);
  });

  it.each([
    ["a non-wav body", new Response("<html>"), 502, "dub_bad_output"],
    [
      "a full queue",
      Response.json({ error: { code: "busy" } }, { status: 429 }),
      429,
      "dub_rate_limited",
    ],
    [
      "an upstream error body",
      Response.json({ error: { code: "synthesis_failed", message: "正文回显" } }, { status: 500 }),
      502,
      "dub_synthesis_failed",
    ],
  ])("rejects %s without echoing it", async (_name, response, status, code) => {
    const { client, file } = setup(null, () => response);
    NodeFS.writeFileSync(file("up"), "");
    const outcome = await client.synthesize("一", request);
    expect(outcome).toMatchObject({ ok: false, status, code });
    expect(JSON.stringify(outcome)).not.toContain("正文回显");
  });
});
