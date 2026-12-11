import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarNavigationSettings } from "../settings/SidebarNavigationSettings";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";

vi.mock(import("./SidebarWebEntries.cn"), () => ({
  SidebarWebEntries: () => <button type="button" aria-label="浏览器" />,
}));

const STORAGE_KEY = "t3code.hiddenNavigationEntries";

describe("sidebar browser entry visibility", () => {
  it("hides the browser entry from the navigation setting and brings it back on reset", async () => {
    // A value saved before the browser entry existed still decodes and shows it.
    localStorage.setItem(STORAGE_KEY, JSON.stringify(["issues"]));
    using _cleanup = { [Symbol.dispose]: () => localStorage.removeItem(STORAGE_KEY) };
    await page.viewport(900, 600);
    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
        <SidebarNavigationSettings />
      </SidebarProvider>,
    );

    const entry = () => screen.container.querySelector('button[aria-label="浏览器"]');
    expect(entry()).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /^Navigation entries:/ }));
    const browserItem = page.getByRole("menuitemcheckbox", { name: "Browser" });
    await expect.element(browserItem).toHaveAttribute("aria-checked", "true");
    await userEvent.click(browserItem);
    await expect.element(browserItem).toHaveAttribute("aria-checked", "false");
    await userEvent.keyboard("{Escape}");

    expect(entry()).toBeNull();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]")).toContain("browser");

    await userEvent.click(screen.getByRole("button", { name: "Show all navigation entries" }));
    expect(entry()).not.toBeNull();
  });
});
