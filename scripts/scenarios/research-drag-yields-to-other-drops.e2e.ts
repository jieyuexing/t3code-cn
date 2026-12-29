/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Dragging past a thread links nothing once the drop lands on a folder or the composer",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("alpha");
    const other = await t3.project("beta");
    const dragged = await t3.thread({ project, title: "Dragged", messages: ["a"] });
    const passed = await t3.thread({ project, title: "Passed", messages: ["b"] });
    await t3.thread({ project: other, title: "Elsewhere", messages: ["c"] });
    await t3.open(passed, { boringSidebarEnabled: true });

    const nested = browser.locator('[data-testid="research-thread-row"]');
    const over = browser.locator("[data-research-over]");
    const centerOf = async (selector: string) => {
      const rect = await browser.locator(selector).first().boundingBox();
      if (!rect) throw new Error(`${selector} is not on screen`);
      return { x: rect.x + 60, y: rect.y + rect.height / 2 };
    };
    const rowOf = (threadId: string) => `[data-sidebar-row$=":${threadId}"]`;
    const folder = '[data-project-folder]:has-text("beta")';
    await browser.locator(folder).first().waitFor();
    await browser.locator(rowOf(dragged.threadId)).first().waitFor();

    const dragPast = async () => {
      const from = await centerOf(rowOf(dragged.threadId));
      const via = await centerOf(rowOf(passed.threadId));
      await browser.mouse.move(from.x, from.y);
      await browser.mouse.down();
      await browser.mouse.move(from.x + 80, from.y);
      await browser.mouse.move(via.x + 80, via.y);
      await expect(over).toHaveCount(1);
    };

    await dragPast();
    const onFolder = await centerOf(folder);
    await browser.mouse.move(onFolder.x + 80, onFolder.y);
    await expect(browser.locator("[data-thread-move-over]")).toHaveCount(1);
    await expect(over).toHaveCount(0);
    await app.screenshot("23-folder-takes-over");
    await browser.mouse.up();
    await screen.getByRole("dialog").first().waitFor();
    await expect(nested).toHaveCount(0);
    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("dialog")).toHaveCount(0);

    await dragPast();
    const onComposer = await centerOf('[data-testid="composer-editor"]');
    await browser.mouse.move(onComposer.x, onComposer.y);
    await expect(over).toHaveCount(0);
    await browser.mouse.up();
    await expect(screen.getByRole("textbox").first()).toContainText("Dragged");
    await expect(nested).toHaveCount(0);

    // 同一段拖动停在会话上松手，仍然是关联。
    await dragPast();
    await browser.mouse.up();
    await expect(nested).toHaveCount(0);
    const point = await centerOf(rowOf(dragged.threadId));
    await browser.evaluate(({ x, y }) => {
      document.elementFromPoint(x, y)?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: x,
          clientY: y,
        }),
      );
      return null;
    }, point);
    await screen.getByRole("menuitem", "Child threads", { exact: true }).hover();
    await screen.getByRole("menuitem", "Remove from main thread").waitFor();
    await app.screenshot("24-still-links");
  },
);
