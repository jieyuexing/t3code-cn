import { assert, describe, it } from "@effect/vitest";

import {
  installViolentmonkeyApiShim,
  VIOLENTMONKEY_HOMEPAGE,
  type ViolentmonkeyChromeApi,
} from "./violentmonkeyApiShim.cn.ts";

describe("violentmonkeyApiShim", () => {
  it("installs missing MV2 compatibility stubs for Violentmonkey", () => {
    const api: ViolentmonkeyChromeApi = {
      runtime: {
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        getManifest: () => ({ homepage_url: VIOLENTMONKEY_HOMEPAGE }),
      },
      extension: {},
    };

    assert.isTrue(installViolentmonkeyApiShim(api));
    assert.isDefined(api.windows);
    assert.isDefined(api.browserAction);
    assert.isDefined(api.contextMenus);
    assert.isDefined(api.commands);
    assert.isDefined(api.notifications);

    let fileAccess: boolean | undefined;
    api.extension?.isAllowedFileSchemeAccess?.((allowed: boolean) => {
      fileAccess = allowed;
    });
    assert.strictEqual(fileAccess, false);

    let currentWindow: unknown;
    (api.windows as { getCurrent: (cb: (win: unknown) => void) => void }).getCurrent((win) => {
      currentWindow = win;
    });
    assert.deepStrictEqual(currentWindow, { id: 1, focused: true, type: "normal" });

    let createdNotification: string | undefined;
    (
      api.notifications as {
        create: (id: string, opts: object, cb: (id: string) => void) => void;
      }
    ).create("vm-1", {}, (id) => {
      createdNotification = id;
    });
    assert.strictEqual(createdNotification, "vm-1");
  });

  it("ignores non-Violentmonkey extensions and missing runtime ids", () => {
    const other: ViolentmonkeyChromeApi = {
      runtime: {
        id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        getManifest: () => ({ homepage_url: "https://other.example/" }),
      },
    };
    assert.isFalse(installViolentmonkeyApiShim(other));
    assert.isUndefined(other.windows);
    assert.isUndefined(other.browserAction);

    const noId: ViolentmonkeyChromeApi = {
      runtime: { getManifest: () => ({ homepage_url: VIOLENTMONKEY_HOMEPAGE }) },
    };
    assert.isFalse(installViolentmonkeyApiShim(noId));
    assert.isFalse(installViolentmonkeyApiShim(undefined));
  });

  it("preserves already-provided Chrome APIs", () => {
    const customWindows = { custom: true };
    const api: ViolentmonkeyChromeApi = {
      runtime: {
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        getManifest: () => ({ homepage_url: VIOLENTMONKEY_HOMEPAGE }),
      },
      windows: customWindows,
    };

    assert.isTrue(installViolentmonkeyApiShim(api));
    assert.strictEqual(api.windows, customWindows);
  });

  it("patches both chrome and native globalThis.browser with Promise-returning stubs", async () => {
    const chromeApi: ViolentmonkeyChromeApi = {
      runtime: {
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        getManifest: () => ({ homepage_url: VIOLENTMONKEY_HOMEPAGE }),
      },
      extension: {},
      tabs: {},
    };
    const browserApi: ViolentmonkeyChromeApi = {
      runtime: {
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        getManifest: () => ({ homepage_url: VIOLENTMONKEY_HOMEPAGE }),
      },
      extension: {},
      tabs: {},
    };

    assert.isTrue(installViolentmonkeyApiShim(chromeApi, browserApi));
    assert.isDefined(browserApi.notifications);
    assert.isDefined(browserApi.permissions);
    assert.isDefined(browserApi.cookies);
    assert.isDefined(browserApi.downloads);
    assert.isDefined(browserApi.webNavigation);
    assert.isDefined((browserApi.permissions as { onAdded?: unknown }).onAdded);

    const notifId = await (
      browserApi.notifications as { create: (id: string, opts: object) => Promise<string> }
    ).create("vm-2", {});
    assert.strictEqual(notifId, "vm-2");

    const hasPerm = await (
      browserApi.permissions as { contains: (p: object) => Promise<boolean> }
    ).contains({ permissions: ["downloads"] });
    assert.strictEqual(hasPerm, false);
  });

  it("constrains managed script rows so long descriptions never push action buttons off-screen", () => {
    const serialized = installViolentmonkeyApiShim.toString();
    assert.include(serialized, "grid-template-columns:minmax(0,1fr)");
    assert.include(serialized, ".t3cn-ms-row{");
    assert.include(serialized, "min-width:0;max-width:100%;box-sizing:border-box;");
    assert.include(serialized, "flex-shrink:0;white-space:nowrap;");
  });
});
