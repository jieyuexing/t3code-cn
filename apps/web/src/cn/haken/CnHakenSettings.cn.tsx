import type {
  DesktopHakenBridge,
  HakenNativeLinkTarget,
  HakenOpenNativeErrorCode,
} from "@t3tools/contracts/hakenDesktop.cn";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, useState } from "react";

import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { CustomTag } from "~/cn/settings/CustomTag.cn";

import { useHakenDesktopCopy } from "./copy.cn";
import { HakenNativeTab } from "./HakenNativeTab.cn";
import { HakenTranslateTab } from "./HakenTranslateTab.cn";
import { isHakenDesktopSupported } from "./hakenDesktop.logic";

type HakenTabId = "meetings" | "translation" | "native";
const HAKEN_TAB_ORDER: ReadonlyArray<HakenTabId> = ["meetings", "translation", "native"];

export function CnHakenSettings() {
  const copy = useHakenDesktopCopy();
  const supported = isHakenDesktopSupported();
  const bridge = supported ? window.desktopBridge?.haken : undefined;
  if (!supported || bridge === undefined) {
    return (
      <SettingsPageContainer>
        <SettingsSection
          id="haken-meetings-translation"
          title={copy.pageTitle}
          titleAction={<CustomTag />}
        >
          <SettingsRow title={copy.unsupportedTitle} description={copy.unsupportedDescription} />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }

  return <HakenSettingsPanel bridge={bridge} />;
}

export function HakenSettingsPanel({ bridge }: { readonly bridge: DesktopHakenBridge }) {
  const copy = useHakenDesktopCopy();
  const [activeTab, setActiveTab] = useState<HakenTabId>("meetings");
  const [nativeError, setNativeError] = useState<HakenOpenNativeErrorCode | null>(null);

  const openNativeTarget = async (target: HakenNativeLinkTarget) => {
    setNativeError(null);
    const result = await bridge.openNative(target).catch(() => null);
    if (result === null || !result.ok) {
      setNativeError(result === null ? "open_failed" : result.code);
      setActiveTab("native");
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = HAKEN_TAB_ORDER.indexOf(activeTab);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const nextTab =
        HAKEN_TAB_ORDER[(index + delta + HAKEN_TAB_ORDER.length) % HAKEN_TAB_ORDER.length]!;
      setActiveTab(nextTab);
      event.currentTarget.querySelector<HTMLElement>(`#haken-tab-${nextTab}`)?.focus();
    }
  };

  const tabLabel = (id: HakenTabId) =>
    id === "meetings"
      ? copy.tabMeetings
      : id === "translation"
        ? copy.tabTranslation
        : copy.tabNative;

  return (
    <SettingsPageContainer>
      <SettingsSearchTarget id="haken-meetings-translation">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
          <div className="flex items-center gap-2">
            <h1 className="text-base font-semibold">{copy.pageTitle}</h1>
            <CustomTag />
          </div>
          <div
            role="tablist"
            aria-label={copy.pageTitle}
            onKeyDown={handleTabKeyDown}
            className="flex items-center gap-1"
          >
            {HAKEN_TAB_ORDER.map((tabId) => (
              <Button
                key={tabId}
                id={`haken-tab-${tabId}`}
                role="tab"
                type="button"
                size="sm"
                variant={activeTab === tabId ? "default" : "outline"}
                tabIndex={activeTab === tabId ? 0 : -1}
                aria-selected={activeTab === tabId}
                aria-controls={`haken-panel-${tabId}`}
                onClick={() => setActiveTab(tabId)}
              >
                {tabLabel(tabId)}
              </Button>
            ))}
          </div>
        </div>
      </SettingsSearchTarget>

      <div
        id="haken-panel-meetings"
        role="tabpanel"
        aria-labelledby="haken-tab-meetings"
        hidden={activeTab !== "meetings"}
      >
        <SettingsSection title={copy.tabMeetings}>
          <div className="flex flex-wrap items-center justify-between gap-2 p-4">
            <p className="text-sm text-muted-foreground">{copy.meetingWorkspaceDescription}</p>
            <Button size="sm" variant="outline" render={<Link to="/meetings" search={{}} />}>
              {copy.meetingWorkspaceLink}
            </Button>
          </div>
        </SettingsSection>
      </div>
      <div
        id="haken-panel-translation"
        role="tabpanel"
        aria-labelledby="haken-tab-translation"
        hidden={activeTab !== "translation"}
      >
        <HakenTranslateTab bridge={bridge} copy={copy} />
      </div>
      <div
        id="haken-panel-native"
        role="tabpanel"
        aria-labelledby="haken-tab-native"
        hidden={activeTab !== "native"}
      >
        <HakenNativeTab copy={copy} nativeError={nativeError} onOpenNative={openNativeTarget} />
      </div>
    </SettingsPageContainer>
  );
}
