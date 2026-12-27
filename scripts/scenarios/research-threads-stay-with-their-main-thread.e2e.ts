/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Research threads can be made, linked, summarized, and let go from their main thread",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const main = await t3.thread({ project, title: "主线方案", messages: ["开个头"] });
    const existing = await t3.thread({ project, title: "旧的调研", messages: ["查一下索引"] });
    await t3.thread({ project, title: "不相干的会话", messages: ["别的事"] });
    await t3.open("/settings/general");
    await screen.getByLabel("Language", { exact: true }).tap({ timeout: 120_000 });
    await screen.getByText("中文（简体）", { exact: true }).tap();
    await screen.getByLabel("语言", { exact: true }).waitFor();
    await t3.open(main);

    const row = (threadId: string) => browser.locator(`[data-sidebar-row$=":${threadId}"]`).first();
    const nested = browser.locator('[data-testid="research-thread-row"]');
    const nestedTitles = () =>
      browser.evaluate(() =>
        Array.from(
          document.querySelectorAll('[data-testid="research-thread-row"] [dir]'),
          (title) => title.textContent,
        ),
      );
    const box = async (threadId: string) => {
      const rect = await row(threadId).boundingBox();
      if (!rect) throw new Error("The thread has no row");
      return { x: rect.x + 60, y: rect.y + rect.height / 2 };
    };
    const openMenu = async (threadId: string) => {
      const point = await box(threadId);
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
      await screen.getByRole("menuitem", "研究子会话", { exact: true }).hover();
    };
    const pick = async (threadId: string, item: string) => {
      await openMenu(threadId);
      await screen.getByRole("menuitem", item).tap();
    };
    const composer = screen.getByRole("textbox").first();
    const replies = screen.getByText("fixture turn complete", { exact: false });
    await expect(replies).toHaveCount(1);
    await composer.pressSequentially("先定存储方案");
    await composer.press("Enter");
    await expect(replies).toHaveCount(2);
    const ownRows = browser.locator('[data-testid="sidebar-row-card"]');

    // 空白：不带主会话的历史，人直接在里面续聊。
    await openMenu(main.threadId);
    await screen.getByRole("menuitem", "新建：空白").waitFor();
    await app.screenshot("01-menu");
    await screen.getByRole("menuitem", "新建：空白").tap();
    await expect(nested).toHaveCount(1);
    await expect(replies).toHaveCount(0);
    await composer.pressSequentially("比较两种缓存");
    await composer.press("Enter");
    await expect(replies).toHaveCount(1);
    await app.screenshot("02-blank-continued");

    // 继承：看得到主会话的回复，且主会话没有因此被放进新分组。
    await pick(main.threadId, "新建：继承当前上下文");
    await expect(nested).toHaveCount(2);
    await expect(ownRows).toHaveCount(3);
    await expect(replies).toHaveCount(2);
    await expect(browser.locator("[data-group-within]")).toHaveCount(0);
    await app.screenshot("03-inherited");

    // 摘要：原文摘录留在草稿里，没有自动发送。
    await pick(main.threadId, "新建：仅带摘要");
    await expect(nested).toHaveCount(3);
    await expect(composer).toContainText("先定存储方案");
    await expect(screen.getByText("暂无消息", { exact: true })).toBeVisible();
    await app.screenshot("04-brief-draft");

    // 横向拖到主会话下。
    const from = await box(existing.threadId);
    await browser.mouse.move(from.x, from.y);
    await browser.mouse.down();
    await browser.mouse.move(from.x + 80, from.y);
    const to = await box(main.threadId);
    await browser.mouse.move(to.x + 80, to.y);
    await expect(browser.locator("[data-research-over]")).toHaveCount(1);
    await app.screenshot("05-drag");
    await browser.mouse.up();
    await expect(nested).toHaveCount(4);
    await expect(ownRows).toHaveCount(2);
    expect(await nestedTitles()).toContain("旧的调研");

    // 收起状态和关联都经得起重载。
    const heading = screen.getByRole("button", /^研究线 4/);
    await browser.reload();
    await expect(nested).toHaveCount(4);
    await app.screenshot("06-after-reload");
    await row(main.threadId).click();
    await heading.tap();
    await expect(nested).toHaveCount(0);
    await browser.reload();
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(nested).toHaveCount(0);
    await app.screenshot("07-collapsed-after-reload");
    await heading.tap();
    await expect(nested).toHaveCount(4);

    // 汇总：接在已有草稿后面，不发送；没有消息的研究线选不了。
    await composer.pressSequentially("我先写到一半");
    await screen.getByRole("button", "汇总研究线…").tap();
    const dialog = screen.getByRole("dialog", "汇总研究线");
    await expect(dialog.getByRole("checkbox")).toHaveCount(4);
    await app.screenshot("08-summary-dialog");
    await dialog.getByRole("button", "加到草稿").tap();
    await expect(composer).toContainText("我先写到一半");
    await expect(composer).toContainText("t3_thread_read");
    await expect(composer).toContainText("旧的调研");
    await expect(replies).toHaveCount(2);
    await app.screenshot("09-summary-draft");

    // 解除：回到自己的行，历史还在。
    await pick(existing.threadId, "解除关联");
    await expect(nested).toHaveCount(3);
    await expect(ownRows).toHaveCount(3);
    await row(existing.threadId).click();
    await expect(replies).toHaveCount(1);
    await app.screenshot("10-unlinked");
  },
);
