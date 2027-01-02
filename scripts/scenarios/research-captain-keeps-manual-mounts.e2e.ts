import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "A captain keeps its manually attached threads independent of the threads it runs",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const make = async (title: string, message: string) => ({
      title,
      threadId: ThreadId.make((await t3.thread({ project, title, messages: [message] })).threadId),
    });
    const main = await make("Release coordinator", "Plan the release");
    const mounted = await make("Research notes", "Keep this original research history");
    const worker = await make("Release checklist", "Prepare the checklist");
    const researchTag = `cn:research:${canonicalJsonDigest(main.threadId)}`;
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
    const read = async (threadId: ThreadId) =>
      (await connect((client) => client["orchestration.getThreadProjection"]({ threadId }))).thread;
    const association = async (threadId: ThreadId) => {
      const { tags, lineage, takenOver } = await read(threadId);
      return { tags, lineage, takenOver: takenOver ?? null };
    };
    const choose = async ({ title }: { title: string }, item: string) => {
      await screen.getByRole("button", `Thread actions for ${title}`, { exact: true }).tap();
      await screen.getByRole("menuitem", item, { exact: true }).tap();
    };
    const panelSelector = '[data-testid="captain-threads"]';
    const panel = browser.locator(panelSelector);
    const directlyAttached = browser.locator(`${panelSelector} [data-testid="mounted-children"]`);
    const mountButton = directlyAttached.getByRole("button", mounted.title, { exact: true });
    const openCaptainDetails = async () => {
      await screen
        .getByRole("navigation", "App rail")
        .getByRole("button", "Thread details", { exact: true })
        .tap();
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("heading", "Managed by captain", { exact: true })).toBeVisible();
      await expect(mountButton).toBeVisible();
      // 检查浮卡背景，并等打开动画结束后再截图。
      await expect
        .poll(() =>
          browser.evaluate((selector) => {
            const element = document.querySelector<HTMLElement>(selector);
            const pixel = document.createElement("canvas").getContext("2d");
            if (!element || !pixel) return null;
            pixel.fillStyle = "transparent";
            pixel.fillStyle = getComputedStyle(element).backgroundColor;
            pixel.fillRect(0, 0, 1, 1);

            let settled = true;
            for (let layer: HTMLElement | null = element; layer; layer = layer.parentElement) {
              if (getComputedStyle(layer).opacity !== "1") {
                settled = false;
                break;
              }
            }
            return {
              opaque: pixel.getImageData(0, 0, 1, 1).data[3] === 255,
              fits: element.scrollWidth <= element.clientWidth,
              settled,
            };
          }, panelSelector),
        )
        .toEqual({ opaque: true, fits: true, settled: true });
    };
    const moveToCaptain = `Move to ${main.title}`;
    const workerRow = browser.locator(
      `${panelSelector} [data-captain-thread="${worker.threadId}"]`,
    );

    // 用已有手动关联起步，升任时还没有正式受管线程。
    await connect((client) =>
      client["orchestration.dispatchCommand"]({
        type: "thread.tag.set",
        commandId: CommandId.make(`research-captain-mount-${mounted.threadId}`),
        threadId: mounted.threadId,
        tag: researchTag,
        tagged: true,
      }),
    );
    const mountedBefore = await association(mounted.threadId);
    expect(mountedBefore.tags).toContain(researchTag);
    expect(mountedBefore.lineage.parentThreadId).toBeNull();
    expect((await read(main.threadId)).captain ?? null).toBeNull();
    const workerBefore = await association(worker.threadId);

    const { captainsEnabled } = await connect((client) => client["server.getSettings"]({}));
    await using _restoreCaptains = {
      async [Symbol.asyncDispose]() {
        await connect((client) => client["server.updateSettings"]({ patch: { captainsEnabled } }));
      },
    };
    await t3.open("/settings/labs");
    await screen.getByRole("combobox", "Search settings", { exact: true }).fill("i love slop");
    const captains = screen.getByRole("switch", "T3 Captains", { exact: true });
    await captains.check();
    await expect(captains).toBeChecked();
    await t3.open(main);
    await choose(main, "Make captain");
    await expect.poll(async () => (await read(main.threadId)).captain).toBeTruthy();
    await openCaptainDetails();
    await expect(panel.getByText("0 threads", { exact: true })).toBeVisible();
    await app.screenshot("01-captain-with-only-direct-attachment");
    await mountButton.tap();
    await expect
      .poll(async () =>
        decodeURIComponent(new URL(await browser.url()).pathname.split("/").at(-1)!),
      )
      .toBe(mounted.threadId);
    await expect(
      screen.getByText("Keep this original research history", { exact: true }),
    ).toBeVisible();

    await app.screenshot("01b-opened-the-original-attachment");

    // 正式接管是另一区，手动挂载不占正式计数。
    await t3.open(worker);
    await choose(worker, moveToCaptain);
    await expect
      .poll(async () => (await read(worker.threadId)).lineage.parentThreadId)
      .toBe(main.threadId);
    await t3.open(main);
    await openCaptainDetails();
    await expect(panel.getByText("1 thread", { exact: true })).toBeVisible();
    await expect(panel.getByRole("button", "Done 1", { exact: true })).toBeVisible();
    await expect(workerRow).toContainText(worker.title);
    await expect(directlyAttached.getByText(worker.title, { exact: true })).toHaveCount(0);
    await expect(panel.getByText(mounted.title, { exact: true })).toHaveCount(1);
    await app.screenshot("02-captain-with-both-partitions");

    // 把仍有手动关联的会话正式移交给同一 Captain，必须明确拒绝并保留关系。
    await t3.open(mounted);
    await choose(mounted, moveToCaptain);
    await expect(
      screen.getByText("Could not move the thread to the captain", { exact: true }),
    ).toBeVisible();
    await expect(screen.getByText(/remove that manual association/i)).toBeVisible();
    expect(await association(mounted.threadId)).toEqual(mountedBefore);
    expect((await read(worker.threadId)).lineage.parentThreadId).toBe(main.threadId);
    await app.screenshot("03-existing-attachment-blocks-handoff");

    await t3.open(worker);
    await screen.getByRole("button", "Remove from captain", { exact: true }).tap();
    await expect.poll(() => association(worker.threadId)).toEqual(workerBefore);
    await t3.open(main);
    await openCaptainDetails();
    await expect(panel.getByText("0 threads", { exact: true })).toBeVisible();
    await app.screenshot("04-after-taking-the-worker-back");

    // 降级也会归还接管来的会话，普通主会话的手动挂载仍可打开。
    await t3.open(worker);
    await choose(worker, moveToCaptain);
    await expect
      .poll(async () => (await read(worker.threadId)).lineage.parentThreadId)
      .toBe(main.threadId);
    await t3.open(main);
    await choose(main, "Stop being captain");
    await expect.poll(async () => (await read(main.threadId)).captain ?? null).toBeNull();
    await expect.poll(() => association(worker.threadId)).toEqual(workerBefore);
    expect(await association(mounted.threadId)).toEqual(mountedBefore);
    await screen.getByRole("button", `Thread actions for ${main.title}`, { exact: true }).tap();
    await screen.getByRole("menuitem", "Child threads", { exact: true }).hover();
    await screen.getByRole("menuitem", "View child threads…", { exact: true }).tap();
    const ordinaryPanel = browser.locator('[data-testid="thread-subagents-panel"]');
    const ordinaryMount = ordinaryPanel.getByRole("button", mounted.title, { exact: true });
    await expect(ordinaryMount).toBeVisible();
    await expect(ordinaryPanel.getByText(worker.title, { exact: true })).toHaveCount(0);
    await app.screenshot("05-after-demotion-the-direct-attachment-remains");
    await ordinaryMount.tap();
    await expect(
      screen.getByText("Keep this original research history", { exact: true }),
    ).toBeVisible();
  },
);
