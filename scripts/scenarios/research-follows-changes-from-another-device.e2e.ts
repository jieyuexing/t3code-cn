/// <reference lib="dom" />
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2Command, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

type Change = OrchestrationV2Command extends infer Command
  ? Command extends { readonly commandId: CommandId }
    ? Omit<Command, "commandId">
    : never
  : never;

test(
  "Research keeps the main thread's safeguards and follows what another device changes",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const make = async (title: string) =>
      ThreadId.make((await t3.thread({ project, title, messages: [title] })).threadId);
    const main = await make("Main line");
    const kept = await make("Kept research");
    const secret = await make("Secret research");
    const late = await make("Late research");
    const link = `cn:research:${canonicalJsonDigest(main)}`;

    const connect = <A>(
      use: (
        client: Effect.Success<ReturnType<typeof rpcClient>>,
      ) => Effect.Effect<A, unknown, never>,
    ) =>
      runPromise(
        rpcClient(T3_HOME, app.baseUrl ?? "").pipe(
          Effect.flatMap(use),
          Effect.scoped,
          Effect.orDie,
        ),
      );
    let sent = 0;
    const change = (...changes: ReadonlyArray<Change>) =>
      connect((client) =>
        Effect.forEach(
          changes,
          (command) =>
            client["orchestration.dispatchCommand"]({
              ...command,
              commandId: CommandId.make(`research-${main}-${(sent += 1)}`),
            }),
          { discard: true },
        ),
      );
    const tag = (threadId: ThreadId, value: string): Change => ({
      type: "thread.tag.set",
      threadId,
      tag: value,
      tagged: true,
    });
    const projection = (threadId: string) =>
      connect((client) =>
        client["orchestration.getThreadProjection"]({
          threadId: ThreadId.make(threadId),
          acceptPrunedOffWindowMessages: true,
        }),
      );
    const read = async (threadId: string) => (await projection(threadId)).thread;
    const settings = (on: boolean) =>
      connect((client) =>
        client["server.updateSettings"]({
          patch: {
            hideTaggedThreads: on,
            hiddenThreadTags: on ? ["hide-me"] : [],
            threadGroupsEnabled: on,
          },
        }),
      );

    await change(
      { type: "thread.interaction-mode.set", threadId: main, interactionMode: "plan" },
      tag(main, "ETECH"),
      tag(main, "business"),
      tag(kept, link),
      tag(secret, link),
      tag(secret, "hide-me"),
    );
    await t3.open({ threadId: main });
    const nested = browser.locator('[data-testid="research-thread-row"]');
    const composer = screen.getByRole("textbox").first();
    const pick = async (item: string, before?: () => Promise<unknown>) => {
      await browser.evaluate((id) => {
        const row = document.querySelector(`[data-sidebar-row$=":${id}"]`)!;
        const { x, y, height } = row.getBoundingClientRect();
        row.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x + 60,
            clientY: y + height / 2,
          }),
        );
        return null;
      }, main);
      await screen.getByRole("menuitem", "Child threads", { exact: true }).hover();
      await screen.getByRole("menuitem", item).waitFor();
      await before?.();
      await screen.getByRole("menuitem", item).tap();
    };
    const currentThreadId = async () =>
      decodeURIComponent(new URL(await browser.url()).pathname.split("/").at(-1)!);
    const openThreadId = async (previous: string) => {
      await expect.poll(currentThreadId).not.toBe(previous);
      await expect(nested).toHaveCount(0);
      const id = await currentThreadId();
      await expect(browser.locator(`[data-sidebar-row$=":${id}"]`).first()).toBeVisible();
      return id;
    };

    try {
      // 弹窗开着时，另一台设备隐藏了一条、又关联了一条：前者不能进汇总，后者不能自动进。
      await expect(browser.locator(`[data-sidebar-row$=":${main}"]`).first()).toBeVisible();
      await expect(nested).toHaveCount(0);
      await pick("Summarize child threads…");
      const dialog = screen.getByRole("dialog", "Summarize child threads");
      await expect(dialog.getByRole("checkbox", "Secret research")).toBeChecked();
      await change(tag(late, link));
      await settings(true);
      await expect(dialog.getByRole("checkbox", "Secret research")).toHaveCount(0);
      await expect(dialog.getByRole("checkbox", "Late research")).not.toBeChecked();
      await app.screenshot("20-dialog-after-remote-change");
      await dialog.getByRole("button", "Add to draft").tap();
      await expect(composer).toContainText("Kept research");
      const draft = (await composer.textContent()) ?? "";
      expect(draft).not.toContain("Secret research");
      expect(draft).not.toContain("Late research");

      // 空白和摘录都守住计划模式和公司资料保护，不带走业务标签。
      const firstSource = await currentThreadId();
      await pick("New blank");
      const blankId = await openThreadId(firstSource);
      const blank = await read(blankId);
      await pick("New with a brief only");
      const brief = await read(await openThreadId(blankId));
      await expect(composer).toContainText("Task for this thread:");
      for (const thread of [blank, brief]) {
        expect(thread.interactionMode).toBe("plan");
        expect(thread.runtimeMode).toBe("full-access");
        expect([...(thread.tags ?? [])].toSorted()).toEqual(["cn:company", link].toSorted());
      }

      // 首次发送真的跑起来以后，会话仍在计划模式。
      await browser.locator(`[data-sidebar-row$=":${blankId}"]`).first().tap();
      await expect(composer).not.toContainText("Task for this thread:");
      await composer.fill("First question");
      await composer.press("Enter");
      await expect.poll(async () => (await projection(blankId)).runs.length).toBeGreaterThan(0);
      expect((await read(blankId)).interactionMode).toBe("plan");

      // 菜单打开后另一台设备才分的组，继承时不能拆掉。
      const group: ThreadGroup = { id: "release-group", name: "Release" };
      const inheritSource = await currentThreadId();
      await pick("New with this thread's context", () =>
        change({ type: "thread.group.set", threadId: main, group }),
      );
      const inherited = await read(await openThreadId(inheritSource));
      expect(inherited.interactionMode).toBe("plan");
      expect(inherited.group?.id).toBe(group.id);
      expect((await read(main)).group?.id).toBe(group.id);
      await app.screenshot("21-group-kept");

      // 从子会话普通分叉出来的会话是独立的一条。
      const fork = ThreadId.make(`fork-of-${kept}`);
      await change({
        type: "thread.fork",
        createdBy: "user",
        creationSource: "web",
        sourceThreadId: kept,
        targetThreadId: fork,
        sourcePoint: { type: "latest_stable" },
      });
      await browser.locator(`[data-sidebar-row$=":${fork}"]`).first().waitFor();
      await expect(nested).toHaveCount(0);
      expect((await read(fork)).tags ?? []).not.toContain(link);
      await app.screenshot("22-plain-fork-stands-alone");

      // 从别的会话打开主会话的面板，只能看到当前仍可见的关联。
      await pick("View child threads…");
      const panel = browser.locator('[data-testid="thread-subagents-panel"]');
      await expect(panel).toContainText("Kept research");
      await expect(panel).toContainText("Late research");
      await expect(panel).not.toContainText("Secret research");
      await app.screenshot("23-visible-child-threads");
      await panel.getByRole("button", "Kept research").tap();
      await expect.poll(currentThreadId).toBe(kept);
    } finally {
      await settings(false);
    }
  },
);
