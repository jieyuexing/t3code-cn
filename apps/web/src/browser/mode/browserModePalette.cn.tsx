/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useRouter } from "@tanstack/react-router";
import { GlobeIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { isPreviewSupportedInRuntime } from "~/previewStateStore";

import { BROWSER_MODE_COMMAND, toggleBrowserMode } from "./browserMode.cn";

/** The palette's way into browser mode; the desktop app only, as the sidebar entry. */
export function useBrowserModePaletteItem(): CommandPaletteActionItem | null {
  const router = useRouter();
  if (!isPreviewSupportedInRuntime()) return null;
  return {
    kind: "action",
    value: "action:cn-browser-mode",
    searchTerms: ["browser", "web", "浏览器", "网页", "整页", "ai browser", "x"],
    title: "打开浏览器（整页）",
    icon: <GlobeIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: BROWSER_MODE_COMMAND,
    run: async () => {
      await toggleBrowserMode(router);
    },
  };
}
