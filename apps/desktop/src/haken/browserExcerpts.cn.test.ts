import { describe, expect, it, vi } from "vite-plus/test";

import { makeBrowserExcerptService } from "./browserExcerpts.cn.ts";
import type { HakenProcessRunInput, HakenProcessRunResult } from "./hakenDesktop.cn.ts";

const url = new URL("https://example.com/story?id=2");
const selection = { url, title: "Page title", text: "Selected line one.\nLine two." };
const stdout = (json: unknown): HakenProcessRunResult => ({
  code: 0,
  stdout: JSON.stringify(json),
  stderr: "",
  timedOut: false,
  overflow: false,
});

function makeService() {
  const runProcess = vi.fn(async (_input: HakenProcessRunInput) => stdout(null));
  const service = makeBrowserExcerptService({
    runProcess,
    resolveBinary: () => "/local/haken",
    siteBlocked: (_url, title) => title === "Company fixture",
  });
  return { service, runProcess };
}

describe("Haken browser excerpts", () => {
  it("passes fixed ingest arguments and no URL or text on argv, separates excerpts and retries deterministically", async () => {
    const { service, runProcess } = makeService();
    const items = new Set<string>();
    runProcess.mockImplementation(async ({ args, stdin }) => {
      expect(args).toEqual(["ingest", "item", "--file", "-", "--json"]);
      expect(stdin).toBeDefined();
      const item = JSON.parse(stdin ?? "");
      expect(item).toMatchObject({
        source: "web",
        link: url.href,
        attention_level: "l2_intentional",
      });
      const existing = items.has(item.external_id);
      items.add(item.external_id);
      return stdout({
        schema_version: 1,
        inserted: existing ? 0 : 1,
        revised: 0,
        unchanged: existing ? 1 : 0,
        rejected: 0,
        items: [
          {
            index: 0,
            external_id: item.external_id,
            status: existing ? "unchanged" : "inserted",
            privacy_tier: item.privacy_tier,
          },
        ],
      });
    });
    expect(await service.save(selection, "local_only")).toEqual({
      ok: true,
      status: "saved",
      privacy: "local_only",
    });
    expect(await service.save(selection, "local_only")).toEqual({
      ok: true,
      status: "unchanged",
      privacy: "local_only",
    });
    expect(
      await service.save({ ...selection, text: "Another selection." }, "local_only"),
    ).toMatchObject({ ok: true, status: "saved" });
    expect(await service.save(selection, "private")).toMatchObject({ ok: true, status: "saved" });
    expect(items.size).toBe(3);
    expect(JSON.parse(runProcess.mock.calls[0]?.[0].stdin ?? "").text).toBe(selection.text);
  });

  it("treats an exit-zero rejection as failure and stops blocked inputs before CLI", async () => {
    const { service, runProcess } = makeService();
    runProcess.mockResolvedValueOnce(
      stdout({ rejected: 1, items: [{ index: 0, status: "rejected" }] }),
    );
    expect(await service.save(selection, "local_only")).toEqual({ ok: false, code: "rejected" });
    for (const link of [
      "file:///x",
      "https://name:secret@example.com/",
      "https://example.com/?X-Amz-Signature=sample",
      "https://example.com/?Code=fixture&State=fixture",
      "https://example.com/?redirect=https%3A%2F%2Fuser%3Asecret%40example.org%2F",
      "https://example.com/#/callback?access_token=sample",
      "https://example.com/page%3Bjsessionid=sample",
      "https://example.com/%6Cogin",
      "https://[::ffff:c0a8:101]/x",
      "https://127.0.0.1/",
      "https://company.internal/example",
    ]) {
      expect(await service.save({ ...selection, url: new URL(link) }, "private")).toEqual({
        ok: false,
        code: "blocked_site",
      });
    }
    expect(await service.save({ ...selection, title: "Company fixture" }, "private")).toEqual({
      ok: false,
      code: "blocked_site",
    });
    expect(await service.save({ ...selection, text: "x".repeat(8_001) }, "private")).toEqual({
      ok: false,
      code: "too_large",
    });
    expect(runProcess).toHaveBeenCalledTimes(1);
  });

  it("lists only marked safe projections, strips internal metadata, and keeps hidden text absent", async () => {
    const { service, runProcess } = makeService();
    const row = {
      source: "web",
      started_at: "2026-12-29T01:02:03Z",
      link: url.href,
    };
    runProcess.mockResolvedValueOnce(
      stdout([
        {
          ...row,
          title: "T3EXCERPT Original title",
          body: selection.text,
          structured: { cognitive: { tags: ["t3-browser-excerpt"] } },
        },
        {
          ...row,
          title: "T3EXCERPT Local title",
          structured: { text: "Must not be copied" },
        },
        { ...row, title: "Ordinary page", body: "Unrelated web data" },
        { ...row, title: "T3EXCERPT Unmarked body", body: "Unrelated content" },
        {
          ...row,
          title: "T3EXCERPT Unsafe",
          link: "https://example.com/?token=secret",
          body: "Unsafe",
        },
      ]),
    );
    expect(await service.list()).toEqual({
      ok: true,
      excerpts: [
        {
          key: expect.stringMatching(/^[0-9a-f]{64}$/u),
          title: "Original title",
          url: url.href,
          savedAt: row.started_at,
          text: selection.text,
        },
        {
          key: `${row.started_at}:1`,
          title: "Local title",
          url: url.href,
          savedAt: row.started_at,
          text: null,
        },
      ],
    });
    expect(runProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "--caller",
          "t3-browser-excerpts",
          "timeline",
          "--source",
          "web",
          "--query",
          "T3EXCERPT",
          "--json",
        ],
        stdin: undefined,
      }),
    );
    runProcess.mockResolvedValueOnce({ ...stdout({ error_code: "read_denied" }), code: 9 });
    expect(await service.list()).toEqual({ ok: false, code: "read_denied" });
    runProcess.mockResolvedValueOnce({ ...stdout(null), code: 3 });
    expect(await service.list()).toEqual({ ok: false, code: "outdated" });
    runProcess.mockResolvedValueOnce({ ...stdout(null), code: 4 });
    expect(await service.list()).toEqual({ ok: false, code: "migration_required" });
  });

  it("bounds searches without losing the last nanosecond and rereads only matching permitted text", async () => {
    const { service, runProcess } = makeService();
    const from = "2026-12-29T03:04:00.000Z";
    const to = "2026-12-29T03:05:00.000Z";
    const instant = "2026-12-29T03:04:59.999999999Z";
    const row = {
      source: "web",
      started_at: instant,
      link: url.href,
      title: "T3EXCERPT Last nanosecond",
      body: selection.text,
      structured: { cognitive: { tags: ["t3-browser-excerpt"] } },
    };
    runProcess.mockResolvedValueOnce({ ...stdout(null), overflow: true });
    expect(await service.list()).toEqual({ ok: false, code: "output_limit" });
    runProcess.mockResolvedValueOnce(stdout([row]));
    const range = await service.list({ from, to });
    expect(runProcess.mock.lastCall?.[0].args.slice(-5)).toEqual([
      "--from",
      from,
      "--to",
      instant,
      "--json",
    ]);
    if (!range.ok || !range.excerpts[0]) throw new Error("missing bounded result");
    const { key, savedAt } = range.excerpts[0];
    expect(savedAt).toBe(instant);

    runProcess.mockResolvedValueOnce(stdout([row]));
    expect(await service.readForQuote({ key, savedAt })).toMatchObject({
      ok: true,
      excerpt: { text: selection.text },
    });
    expect(runProcess.mock.lastCall?.[0].args.slice(-5)).toEqual([
      "--from",
      instant,
      "--to",
      instant,
      "--json",
    ]);
    runProcess.mockResolvedValueOnce(stdout([{ ...row, body: "Different text at the same time" }]));
    expect(await service.readForQuote({ key, savedAt })).toEqual({
      ok: false,
      code: "excerpt_changed",
    });
    runProcess.mockResolvedValueOnce({ ...stdout(null), code: 9 });
    expect(await service.readForQuote({ key, savedAt })).toEqual({
      ok: false,
      code: "read_denied",
    });
    expect(await service.list({ from, to: from })).toEqual({ ok: false, code: "invalid_range" });
    expect(runProcess).toHaveBeenCalledTimes(5);
  });
});
