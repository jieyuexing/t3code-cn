import * as NodeFS from "node:fs";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hasStoreListingFor, YUEZHAN_BRAND } from "../../lib/brand.cn";
import { installStoreUpdateProbe } from "./storeUpdateProbe.cn";

const HOUR = 60 * 60_000;

async function installProbe(listed: boolean) {
  let onActive: (() => void) | undefined;
  const read = vi.fn(async () => "42");
  const publish = vi.fn();
  const unsubscribe = vi.fn();
  const subscribeActive = vi.fn((listener: () => void) => {
    onActive = listener;
    return unsubscribe;
  });
  const dispose = installStoreUpdateProbe({
    listed,
    read,
    publish,
    whenReady: () => Promise.resolve(),
    subscribeActive,
  });
  await vi.advanceTimersByTimeAsync(0);
  const resume = async () => {
    onActive?.();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { read, publish, subscribeActive, unsubscribe, dispose, resume };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("商店更新探测", () => {
  it("只有自建安卓发行版没有商店条目", () => {
    expect(hasStoreListingFor(YUEZHAN_BRAND, "android")).toBe(false);
    expect(hasStoreListingFor(YUEZHAN_BRAND, "ios")).toBe(true);
    expect(hasStoreListingFor(undefined, "android")).toBe(true);
    expect(hasStoreListingFor(undefined, "ios")).toBe(true);
  });

  it("独立版启动和回到前台都不发请求", async () => {
    vi.useFakeTimers();
    const probe = await installProbe(hasStoreListingFor(YUEZHAN_BRAND, "android"));
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    await probe.resume();
    probe.dispose();

    expect(probe.read).not.toHaveBeenCalled();
    expect(probe.publish).not.toHaveBeenCalled();
    expect(probe.subscribeActive).not.toHaveBeenCalled();
  });

  it("默认版启动后探测，回到前台按小时节流复查", async () => {
    vi.useFakeTimers();
    const probe = await installProbe(hasStoreListingFor(undefined, "android"));
    expect(probe.read).toHaveBeenCalledTimes(1);
    expect(probe.publish).toHaveBeenCalledWith("42");

    await probe.resume();
    expect(probe.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HOUR);
    await probe.resume();
    expect(probe.read).toHaveBeenCalledTimes(2);

    probe.dispose();
    expect(probe.unsubscribe).toHaveBeenCalledTimes(1);
  });

  // 合并上游时容易丢掉接线行。
  it("商店探测和评分请求都接了开关", () => {
    const source = (name: string) => NodeFS.readFileSync(new URL(name, import.meta.url), "utf8");
    expect(source("./storeUpdate.ts")).toContain("listed: hasStoreListing,");
    expect(source("./reviewPrompt.ts")).toContain("if (!hasStoreListing) return;");
  });
});
