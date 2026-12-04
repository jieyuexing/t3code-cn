import { describe, expect, it } from "vite-plus/test";

import {
  buildFileUploadUrl,
  formatUploadDirectoryLabel,
  normalizeUploadDirectoryPath,
  resolveDropTargetDirectory,
  resolveUploadTargetDirectory,
} from "./fileUpload.logic.cn";

describe("fileUpload.logic.cn", () => {
  const entryKinds = new Map<string, "file" | "directory">([
    ["README.md", "file"],
    ["src/", "directory"],
    ["src/nested/", "directory"],
    ["src/nested/index.ts", "file"],
  ]);

  it("normalizes relative directory paths", () => {
    expect(normalizeUploadDirectoryPath(undefined)).toBe("");
    expect(normalizeUploadDirectoryPath("")).toBe("");
    expect(normalizeUploadDirectoryPath(".")).toBe("");
    expect(normalizeUploadDirectoryPath("/src/nested/")).toBe("src/nested");
  });

  it("resolves toolbar upload target to workspace root, directory itself, or file parent", () => {
    expect(resolveUploadTargetDirectory({ activePath: null, entryKinds })).toBe("");
    expect(resolveUploadTargetDirectory({ activePath: "README.md", entryKinds })).toBe("");
    expect(resolveUploadTargetDirectory({ activePath: "src/", entryKinds })).toBe("src");
    expect(resolveUploadTargetDirectory({ activePath: "src/nested", entryKinds })).toBe(
      "src/nested",
    );
    expect(resolveUploadTargetDirectory({ activePath: "src/nested/index.ts", entryKinds })).toBe(
      "src/nested",
    );
  });

  it("resolves drop target from hovered tree item before fallback path", () => {
    expect(
      resolveDropTargetDirectory({
        hoveredItemPath: "src/nested/",
        fallbackPath: "README.md",
        entryKinds,
      }),
    ).toBe("src/nested");
    expect(
      resolveDropTargetDirectory({
        hoveredItemPath: null,
        fallbackPath: "src/nested/index.ts",
        entryKinds,
      }),
    ).toBe("src/nested");
    expect(
      resolveDropTargetDirectory({
        hoveredItemPath: null,
        fallbackPath: null,
        entryKinds,
      }),
    ).toBe("");
  });

  it("builds authenticated upload URL with query parameters", () => {
    expect(
      buildFileUploadUrl(
        {
          httpBase: "http://127.0.0.1:3773/api/cn",
          wsBase: "ws://127.0.0.1:3773/api/cn",
          query: { ticket: "abc" },
          credentials: false,
        },
        {
          cwd: "/repo",
          directoryPath: "src/nested",
          fileName: "hello.txt",
          overwrite: true,
        },
      ),
    ).toBe(
      "http://127.0.0.1:3773/api/cn/files/upload?ticket=abc&cwd=%2Frepo&directoryPath=src%2Fnested&fileName=hello.txt&overwrite=1",
    );
  });

  it("formats directory label cleanly", () => {
    expect(formatUploadDirectoryLabel("")).toBe("/");
    expect(formatUploadDirectoryLabel("/src/nested/")).toBe("src/nested");
  });
});
