// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    getPreviewConfig: async () => ({
      extensionsCn: {
        violentmonkeyId: "vm-extension",
        kissScriptUrl: "http://127.0.0.1/kiss.user.js",
        xTranslatorScriptUrl: null,
      },
    }),
  } as never,
}));
vi.mock(import("~/state/primaryEnvironment"), async (original) => ({
  ...(await original()),
  localEnvironmentIdAtom: Atom.make(EnvironmentId.make("environment-local")) as never,
}));
vi.mock(import("~/browser/study/browserStudy.cn"), async (original) => ({
  ...(await original()),
  refreshHakenStatus: async () => undefined,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { useBrowserStudyStore } from "../../browser/study/browserStudyStore.cn";
import { BrowserCnSettings } from "./BrowserCnSettings.cn";

describe("userscript and haken status in the desktop app", () => {
  it("shows what the desktop browser actually loaded", async () => {
    useBrowserStudyStore.setState({ hakenStatus: "haken_outdated" });
    await using screen = await render(<BrowserCnSettings />);
    await expect
      .element(screen.getByText("Violentmonkey is loaded in browser tabs."))
      .toBeVisible();
    await expect
      .element(screen.getByText("The local version does not support browser lookup."))
      .toBeVisible();
    await expect
      .element(
        screen.getByText("Translation userscripts: kiss-translator served, X translator missing."),
      )
      .toBeVisible();
  });
});
