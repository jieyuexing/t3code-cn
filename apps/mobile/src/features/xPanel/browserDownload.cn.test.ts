import { describe, expect, it } from "vite-plus/test";

import { downloadFileName } from "./browserDownload.cn";

describe("下载文件名", () => {
  it("优先用脚本给的名字，去掉路径与系统不认的字符", () => {
    expect(downloadFileName("https://a.com/x.png", "../../etc/pass:wd?.txt")).toBe(
      "_.._etc_pass_wd_.txt",
    );
    expect(downloadFileName("https://a.com/x.png", "...hidden")).toBe("hidden");
    expect(downloadFileName("https://a.com/x.png", "a\u0000b\nc.txt")).toBe("a_b_c.txt");
  });

  it("没给名字时取网址最后一段，再没有就叫 download", () => {
    expect(downloadFileName("https://cdn.a.com/img/%E5%9B%BE.png?x=1", "")).toBe("图.png");
    expect(downloadFileName("https://a.com/", "  ")).toBe("download");
    expect(downloadFileName("https://a.com/%E0%A4%A", "")).toBe("download");
    expect(downloadFileName("https://a.com/x", "/".repeat(3))).toBe("___");
    expect(downloadFileName("https://a.com/x", "n".repeat(300))).toHaveLength(120);
  });
});
