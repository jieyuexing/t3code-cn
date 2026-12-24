// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import * as FileUpload from "./FileBrowserUpload.cn";

const ENV_ID = EnvironmentId.make("env-upload-test");

const testState = vi.hoisted(() => ({
  canWriteFiles: true,
  uploadCalls: [] as Array<{
    cwd: string;
    directoryPath: string;
    fileName: string;
    overwrite: boolean;
  }>,
  refreshedDirectories: [] as Array<readonly string[]>,
  conflictNext: false,
}));

function resetState() {
  testState.canWriteFiles = true;
  testState.uploadCalls = [];
  testState.refreshedDirectories = [];
  testState.conflictNext = false;
}

vi.mock("~/state/session", () => ({
  useEnvironmentScope: () => testState.canWriteFiles,
}));

vi.mock("./fileUploadClient.cn", () => ({
  uploadWorkspaceFile: async (input: {
    readonly cwd: string;
    readonly directoryPath: string;
    readonly file: File;
    readonly overwrite: boolean;
  }) => {
    testState.uploadCalls.push({
      cwd: input.cwd,
      directoryPath: input.directoryPath,
      fileName: input.file.name,
      overwrite: input.overwrite,
    });
    if (testState.conflictNext && !input.overwrite) {
      testState.conflictNext = false;
      return {
        ok: false as const,
        conflict: true as const,
        relativePath: `${input.directoryPath ? `${input.directoryPath}/` : ""}${input.file.name}`,
        message: "File already exists.",
      };
    }
    return {
      ok: true as const,
      relativePath: input.file.name,
      sizeBytes: input.file.size,
      overwritten: input.overwrite,
    };
  },
}));

const entryKinds = new Map<string, "file" | "directory">([
  ["src", "directory"],
  ["src/index.ts", "file"],
]);

function UploadHarness({ selectedPath }: { readonly selectedPath: string | null }) {
  const activePathRef = useRef<string | null>(selectedPath);
  const controller = FileUpload.useController(
    {
      environmentId: ENV_ID,
      cwd: "/workspace",
      entryKinds,
      selectedPath,
    },
    {
      activePathRef,
      load: async () => undefined,
      refreshDirectories: () => {
        testState.refreshedDirectories.push(["refreshed"]);
      },
    },
  );

  return (
    <div
      className="relative flex flex-col border"
      data-testid="upload-harness"
      {...controller.dragHandlers}
    >
      <div className="flex items-center gap-2 p-2">
        <FileUpload.Button controller={controller} />
      </div>
      <div data-item-path="src/">src folder</div>
      <FileUpload.Overlays controller={controller} />
    </div>
  );
}

describe("FileBrowserUpload", () => {
  it("uploads a picked file into the active selection's parent directory and handles overwrite conflicts", async () => {
    resetState();
    testState.conflictNext = true;
    await using screen = await render(<UploadHarness selectedPath="src/index.ts" />);

    const input = screen.getByTestId("file-upload-input");
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    await userEvent.upload(input, file);

    await expect.element(screen.getByText("Overwrite existing file?")).toBeVisible();
    await expect.element(screen.getByText(/src\/notes\.txt/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Overwrite" }));

    expect(testState.uploadCalls).toEqual([
      { cwd: "/workspace", directoryPath: "src", fileName: "notes.txt", overwrite: false },
      { cwd: "/workspace", directoryPath: "src", fileName: "notes.txt", overwrite: true },
    ]);
    expect(testState.refreshedDirectories).toEqual([["refreshed"]]);
  });

  it("uploads dropped files directly into the hovered directory row", async () => {
    resetState();
    await using screen = await render(<UploadHarness selectedPath={null} />);

    const row = screen.getByText("src folder").element() as HTMLElement;
    const file = new File(["dropped"], "drop.txt", { type: "text/plain" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);

    row.dispatchEvent(
      new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }),
    );
    await expect.element(screen.getByTestId("file-upload-drop-overlay")).toBeVisible();
    await expect.element(screen.getByText(/Drop files to upload to/)).toBeVisible();

    row.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));

    await vi.waitFor(() => {
      expect(testState.uploadCalls).toEqual([
        { cwd: "/workspace", directoryPath: "src", fileName: "drop.txt", overwrite: false },
      ]);
    });
  });

  it("disables upload button when write scope is missing", async () => {
    resetState();
    testState.canWriteFiles = false;
    await using screen = await render(<UploadHarness selectedPath={null} />);
    await expect.element(screen.getByRole("button", { name: "Upload files" })).toBeDisabled();
  });
});
