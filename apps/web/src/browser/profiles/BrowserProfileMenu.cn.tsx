/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { type PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { resolveBrowserProfilePrivacy } from "@t3tools/contracts/browserPrivacy.cn";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { ShieldCheckIcon, UserRoundIcon } from "lucide-react";

import { findBookmarkForSite } from "~/browser/bookmarks/bookmarkLogic.cn";
import { useBrowserBookmarksStore } from "~/browser/bookmarks/bookmarksStore.cn";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { isPseudoPanelRef } from "~/browser/mode/browserMode.logic.cn";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { openPageInProfile } from "./profileActions.cn";
import {
  accountBaseName,
  createBrowserAccount,
  isCookieExempt,
  pageHostname,
  updateBrowserPrivacy,
  withCookieExemption,
} from "./profileLogic.cn";
import { browserProfileLabel, INCOGNITO_SHARED_NOTE } from "./profileLabels.cn";

/**
 * The address bar's account pill: names any account other than the default and switches the
 * page to another account, in a new tab or in place.
 */
export function BrowserProfileMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly snapshot: PreviewSessionSnapshot | null;
  readonly pageUrl: string;
  /** Tabs a server streams ignore this desktop's privacy settings. */
  readonly desktopRendered: boolean;
}) {
  const { threadRef, snapshot, pageUrl } = props;
  const { profiles, profileId: defaultProfileId } = useBrowserDefaults();
  const privacySettings = useClientSettings((settings) => settings.browserPrivacyCn);
  const bookmarks = useBrowserBookmarksStore((state) => state.items);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const closePreview = useAtomCommand(previewEnvironment.close, { reportFailure: false });

  const profileId = snapshot?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const label = browserProfileLabel(profiles, profileId);
  const privacy = resolveBrowserProfilePrivacy(privacySettings, profileId);
  const strict = props.desktopRendered && privacy.level === "strict";
  const hostname = pageHostname(pageUrl);
  const incognito = profileId === INCOGNITO_BROWSER_PROFILE_ID;
  const prominent = profileId !== defaultProfileId;
  const canSwitch = snapshot !== null && !isPseudoPanelRef(threadRef);
  const otherProfiles = profiles.filter((profile) => profile.id !== profileId);

  const open = async (targetProfileId: string, replace: boolean) => {
    if (!snapshot) return;
    const opened = await openPageInProfile({
      threadRef,
      openPreview,
      source: snapshot,
      url: pageUrl,
      profileId: targetProfileId,
      ...(replace ? { replace: { closePreview } } : {}),
    });
    if (!opened) toastManager.add({ type: "error", title: "无法用该账号打开此页" });
  };

  const openInNewAccount = async (replace: boolean) => {
    const bookmark = findBookmarkForSite(bookmarks, pageUrl);
    const profile = await createBrowserAccount(accountBaseName(pageUrl, bookmark?.title ?? null));
    if (!profile) {
      toastManager.add({ type: "error", title: "账号数量已达上限，请先在设置里删除不用的账号" });
      return;
    }
    toastManager.add({ type: "success", title: `已新建「${profile.name}」` });
    await open(profile.id, replace);
  };

  const profileItems = (replace: boolean) => (
    <>
      {otherProfiles.map((profile) => (
        <MenuItem key={profile.id} onClick={() => void open(profile.id, replace)}>
          <span className="min-w-0 truncate">
            {browserProfileLabel(profiles, profile.id)}
            {profile.id === INCOGNITO_BROWSER_PROFILE_ID ? "（所有无痕标签共用）" : ""}
          </span>
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem onClick={() => void openInNewAccount(replace)}>新建账号并打开</MenuItem>
    </>
  );

  const trigger = prominent ? (
    <MenuTrigger
      render={
        <Badge
          render={<button type="button" />}
          variant={incognito ? "warning" : "info"}
          className="max-w-32 shrink-0"
          data-browser-profile-pill
        />
      }
    >
      <UserRoundIcon />
      <span className="truncate">{label}</span>
    </MenuTrigger>
  ) : (
    <MenuTrigger
      render={
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          aria-label={`账号：${label}`}
          data-browser-profile-pill
        />
      }
    >
      <UserRoundIcon />
    </MenuTrigger>
  );

  return (
    <Menu>
      <SharedTooltipTrigger
        render={<span className="inline-flex shrink-0" />}
        label={incognito ? `无痕：${INCOGNITO_SHARED_NOTE}` : `账号：${label}`}
      >
        {trigger}
      </SharedTooltipTrigger>
      <MenuPopup align="start" sideOffset={6} className="max-w-72">
        <MenuGroup>
          <MenuGroupLabel>
            {label}
            {props.desktopRendered
              ? privacy.level === "strict"
                ? " · 严格隐私"
                : " · 标准隐私"
              : ""}
          </MenuGroupLabel>
          {incognito ? (
            <p className="px-2 pb-1.5 text-xs text-muted-foreground">{INCOGNITO_SHARED_NOTE}</p>
          ) : null}
        </MenuGroup>
        {canSwitch ? (
          <>
            <MenuSeparator />
            <MenuSub>
              <MenuSubTrigger>用另一个账号打开此页</MenuSubTrigger>
              <MenuSubPopup>{profileItems(false)}</MenuSubPopup>
            </MenuSub>
            <MenuSub>
              <MenuSubTrigger>换账号重开（替换此标签）</MenuSubTrigger>
              <MenuSubPopup>{profileItems(true)}</MenuSubPopup>
            </MenuSub>
          </>
        ) : null}
        {strict && hostname !== null ? (
          <>
            <MenuSeparator />
            <MenuCheckboxItem
              checked={isCookieExempt(privacy, hostname)}
              onCheckedChange={(exempt) =>
                void updateBrowserPrivacy((settings) =>
                  withCookieExemption(settings, profileId, hostname, exempt),
                )
              }
            >
              <ShieldCheckIcon />
              <span className="min-w-0 truncate">在 {hostname} 允许第三方 Cookie</span>
            </MenuCheckboxItem>
            <p className="px-2 pb-1.5 text-xs text-muted-foreground">
              页面登录或验证坏了时勾上，刷新后生效。
            </p>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
