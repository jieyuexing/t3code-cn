import { describe, expect, it } from "vite-plus/test";

import {
  addressLabel,
  INITIAL_BAR_SCROLL,
  nextBarScroll,
  type BarScroll,
  pageOf,
} from "./xPanelChrome.cn";

const page = { contentHeight: 3000, viewportHeight: 700 };

/** 按 100ms 一次依次滚到这些位置。 */
function scroll(positions: ReadonlyArray<number>, start: BarScroll = INITIAL_BAR_SCROLL) {
  return positions.reduce(
    (state, y, index) => nextBarScroll(state, { ...page, y }, 1000 + index * 100),
    start,
  );
}

describe("浏览器顶栏收起", () => {
  it("向下滚够一段才收起，抖动不算", () => {
    expect(scroll([10, 20]).collapsed).toBe(false);
    expect(scroll([10, 20, 12, 22, 14]).collapsed).toBe(false);
    expect(scroll([10, 25, 45]).collapsed).toBe(true);
  });

  it("向上滚恢复，回到顶部立即恢复", () => {
    const collapsed = { collapsed: true, y: 500, travel: 0, lockedUntil: 0 };
    expect(scroll([490], collapsed).collapsed).toBe(true);
    expect(scroll([490, 460], collapsed).collapsed).toBe(false);
    expect(
      nextBarScroll({ ...collapsed, lockedUntil: 9999 }, { ...page, y: 0 }, 1000).collapsed,
    ).toBe(false);
  });

  it("刚切换完的滚动位置夹取不再翻回去", () => {
    const collapsed = scroll([10, 60]);
    expect(collapsed.collapsed).toBe(true);
    const clamped = nextBarScroll(collapsed, { ...page, y: 20 }, collapsed.lockedUntil - 1);
    expect(clamped.collapsed).toBe(true);
    // 夹取后的位置成为新的起点，不把差值算进下一次向上滚。
    expect(nextBarScroll(clamped, { ...page, y: 15 }, collapsed.lockedUntil + 1).collapsed).toBe(
      true,
    );
  });

  it("可滚距离太短的页面不收起", () => {
    const short = { contentHeight: 950, viewportHeight: 700 };
    const state = nextBarScroll(INITIAL_BAR_SCROLL, { ...short, y: 80 }, 1000);
    expect(state.collapsed).toBe(false);
  });
});

describe("地址栏显示", () => {
  it("https 只显示域名", () => {
    expect(addressLabel("https://www.v2ex.com/?tab=all")).toBe("v2ex.com");
    expect(addressLabel("https://x.com/home")).toBe("x.com");
  });

  it("明文 http 保留协议与端口", () => {
    expect(addressLabel("http://127.0.0.1:8765/a.html")).toBe("http://127.0.0.1:8765");
  });

  it("账号段不冒充域名，其他协议照原样", () => {
    expect(addressLabel("https://good.com@evil.example/")).toBe("evil.example");
    expect(addressLabel("about:blank")).toBe("");
    expect(addressLabel("data:text/html,hi")).toBe("data:text/html,hi");
  });
});

describe("pageOf", () => {
  it("只改参数和锚点算同一页，换路径算换页", () => {
    expect(pageOf("https://a.com/list?p=2#s3")).toBe(pageOf("https://a.com/list"));
    expect(pageOf("https://a.com/list/1")).not.toBe(pageOf("https://a.com/list"));
  });
});
