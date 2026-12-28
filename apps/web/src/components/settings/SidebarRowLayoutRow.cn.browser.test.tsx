// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import appCss from "../../index.css?inline";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { memoryLocalStorage } from "../../../test/memoryLocalStorage.cn";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../../state/entities";
import {
  useEnvironmentIdentities,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

vi.mock("../../hooks/useLocalStorage", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });

const OFF_KEY = "t3code.cn.sidebarListOptionsOff";
const { useLocalStorage: realUseLocalStorage } = await vi.importActual<
  typeof import("../../hooks/useLocalStorage")
>("../../hooks/useLocalStorage");

// fork（用户 12-11「这些定制化的功能在这个面板里都能有体现」）：面板里能看到 fork 的布局项与列表开关。
describe("「侧边栏线程行」面板里的 fork 定制", () => {
  it("列出「活动日期」「标签」两个布局项和「列表与分组」开关，拖进已隐藏后预览跟着变", async () => {
    using stack = new DisposableStack();
    const previous = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previous));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using storage = memoryLocalStorage(realUseLocalStorage, { [OFF_KEY]: [] });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const environmentId = EnvironmentId.make("local");
    vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
    vi.mocked(useEnvironmentIdentities).mockReturnValue([]);
    vi.mocked(useEnvironmentMachines).mockReturnValue(new Map());
    vi.mocked(useServerConfigs).mockReturnValue(new Map());
    vi.mocked(useProjects).mockReturnValue([]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);

    await using screen = await render(<SidebarRowLayoutRow />);
    await userEvent.click(screen.getByRole("button", { name: "Customize" }));

    const bottom = document.querySelector<HTMLElement>("[data-layout-line=bottom]")!;
    const chip = (id: string) =>
      document.querySelector<HTMLElement>(`[data-layout-key="${id}"]`)!.dataset.layoutItemLine;
    expect(bottom.textContent).toContain("Activity date");
    expect(bottom.textContent).toContain("Tags");
    expect(chip("activeDate")).toBe("bottom");
    expect(chip("tags")).toBe("bottom");
    expect(document.querySelector("[data-sidebar-tags-note]")!.textContent).toContain(
      "cn-auto-tags.json",
    );
    expect(document.querySelectorAll("[data-sidebar-thread-tags]").length).toBeGreaterThan(0);
    expect(document.querySelectorAll("[data-sidebar-thread-active-date]").length).toBeGreaterThan(
      0,
    );

    // 键盘把「标签」从底部移到已隐藏（↓），预览里的标签随之消失。
    document.querySelector<HTMLElement>('[data-layout-key="tags"]')!.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(chip("tags")).toBe("hidden");
    expect(document.querySelectorAll("[data-sidebar-thread-tags]")).toHaveLength(0);

    const options = document.querySelectorAll("[data-sidebar-list-option]");
    expect(options).toHaveLength(8);
    expect(
      document.querySelectorAll("[data-sidebar-list-option] [data-cn-custom-tag]"),
    ).toHaveLength(8);
    const searchByDate = document.querySelector<HTMLElement>(
      "[data-sidebar-list-option=searchByDate] [role=switch]",
    )!;
    expect(searchByDate.getAttribute("aria-checked")).toBe("true");
    await userEvent.click(searchByDate);
    expect(storage.get(OFF_KEY)).toEqual(["searchByDate"]);

    // Reset 同时还原布局和列表开关。
    await userEvent.click(screen.getByRole("button", { name: "Reset", exact: true }));
    expect(chip("tags")).toBe("bottom");
    expect(storage.get(OFF_KEY)).toEqual([]);
  });
});
