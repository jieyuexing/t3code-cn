import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ({ threadRef }) => ({
    openMenu: () => openMenu(threadRef?.threadId),
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

import { render } from "../../../test/render";
import { MediaDrawerControl, useMediaDrawerEntry } from "~/cn/mediaDrawer/MediaDrawerControl.cn";
import { ChatHeader } from "./ChatHeader";

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

// 用户 12-29：标题旁只读小盾牌，替代退役的分类标签。
it("标题旁给公司资料会话画盾牌，窄栏里不挤小；普通会话没有", async () => {
  const view = (tags: ReadonlyArray<string>, width: number) => (
    <div style={{ width }}>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle="A very long company thread title that cannot possibly fit in a narrow header"
        activeThreadTags={tags}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
    </div>
  );
  await using screen = await render(view(["bugfix"], 640));
  const shield = () => screen.container.querySelector<HTMLElement>("[data-company-shield]");
  expect(shield()).toBeNull();

  const measured: Array<Record<string, number>> = [];
  for (const width of [640, 320]) {
    await screen.rerender(view(["ETECH"], width));
    const title = screen.getByRole("button", { name: /^Thread actions for/ }).element();
    const box = shield()!.getBoundingClientRect();
    const gap = title.getBoundingClientRect().left - box.right;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(12);
    measured.push({ width, shieldWidth: box.width, gap, titleWidth: title.clientWidth });
  }
  expect(measured[1]!.shieldWidth).toBe(measured[0]!.shieldWidth);
  console.info("[shield] header", JSON.stringify(measured));

  await userEvent.click(shield()!);
  await expect
    .element(
      page
        .getByRole("dialog")
        .getByText("Model and device dispatch is restricted for this thread."),
    )
    .toBeVisible();
});

function DetailsMediaEntry() {
  return useMediaDrawerEntry("details");
}

it("keeps the media drawer mounted across entry changes and restores focus to the visible entry", async () => {
  const view = (location: "header" | "details") => (
    <MediaDrawerControl location={location}>
      {header("New thread")}
      <DetailsMediaEntry />
    </MediaDrawerControl>
  );
  await using screen = await render(view("header"));
  const headerEntry = screen.getByRole("button", { name: "Media drawer", exact: true });
  const detailsEntry = screen.getByRole("button", { name: "Media library", exact: true });
  const drawer = page.getByRole("dialog", { name: "Media drawer", exact: true });
  const close = drawer.getByRole("button", { name: "Close media drawer" });

  await expect.element(detailsEntry).not.toBeInTheDocument();
  await headerEntry.click();
  await expect.element(close).toBeVisible();
  const opened = drawer.element();

  await screen.rerender(view("details"));
  expect(drawer.element()).toBe(opened);
  await close.click();
  await expect.element(detailsEntry).toHaveFocus();
  await expect.element(headerEntry).not.toBeInTheDocument();

  await detailsEntry.click();
  await expect.element(close).toBeVisible();
  const reopened = drawer.element();
  await screen.rerender(view("header"));
  expect(drawer.element()).toBe(reopened);
  await userEvent.keyboard("{Escape}");
  await expect.element(headerEntry).toHaveFocus();
  await expect.element(detailsEntry).not.toBeInTheDocument();
});

it("does not open the current thread's menu when the parent is right-clicked", async () => {
  openMenu.mockClear();
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Child thread"
      isServerThread
      activeProject={null}
      originTitle="Parent thread"
      originDescription="Open parent thread: Parent thread"
      onOpenOrigin={() => {}}
      originThreadEnvironmentId={EnvironmentId.make("environment")}
      originThreadId={ThreadId.make("parent")}
      rightPanelOpen={false}
    />,
  );
  await screen
    .getByRole("button", { name: "Open parent thread: Parent thread" })
    .click({ button: "right" });
  expect(openMenu).not.toHaveBeenCalledWith("thread");
  expect(openMenu).toHaveBeenLastCalledWith("parent");

  await screen
    .getByRole("button", { name: "Thread actions for Child thread" })
    .click({ button: "right" });
  expect(openMenu).toHaveBeenLastCalledWith("thread");
});
