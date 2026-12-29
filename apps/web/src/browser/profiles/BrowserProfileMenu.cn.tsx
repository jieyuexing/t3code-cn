import { useMessages, useGT, T } from "gt-react";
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
  const resolve = useMessages();
  const gt = useGT();
  const { threadRef, snapshot, pageUrl } = props;
  const { profiles, profileId: defaultProfileId } = useBrowserDefaults();
  const privacySettings = useClientSettings((settings) => settings.browserPrivacyCn);
  const bookmarks = useBrowserBookmarksStore((state) => state.items);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const closePreview = useAtomCommand(previewEnvironment.close, { reportFailure: false });

  const profileId = snapshot?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const label = browserProfileLabel(profiles, profileId, resolve);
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
    if (!opened)
      toastManager.add({ type: "error", title: gt`Could not open this page with that account` });
  };

  const openInNewAccount = async (replace: boolean) => {
    const bookmark = findBookmarkForSite(bookmarks, pageUrl);
    const profile = await createBrowserAccount(accountBaseName(pageUrl, bookmark?.title ?? null));
    if (!profile) {
      toastManager.add({
        type: "error",
        title: gt`Account limit reached. Remove unused accounts in settings.`,
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Created “${{ name: profile.name }}”` });
    await open(profile.id, replace);
  };

  const profileItems = (replace: boolean) => (
    <>
      {otherProfiles.map((profile) => (
        <MenuItem key={profile.id} onClick={() => void open(profile.id, replace)}>
          <span className="min-w-0 truncate">
            {browserProfileLabel(profiles, profile.id, resolve)}
            {profile.id === INCOGNITO_BROWSER_PROFILE_ID ? gt`(shared by all incognito tabs)` : ""}
          </span>
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem onClick={() => void openInNewAccount(replace)}>
        <T>Create account and open</T>
      </MenuItem>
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
          aria-label={gt`Account: ${{ label }}`}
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
        label={
          incognito
            ? gt`Incognito: ${{ note: resolve(INCOGNITO_SHARED_NOTE) }}`
            : gt`Account: ${{ label }}`
        }
      >
        {trigger}
      </SharedTooltipTrigger>
      <MenuPopup align="start" sideOffset={6} className="max-w-72">
        <MenuGroup>
          <MenuGroupLabel>
            {label}
            {props.desktopRendered
              ? privacy.level === "strict"
                ? gt` · Strict privacy`
                : gt` · Standard privacy`
              : ""}
          </MenuGroupLabel>
          {incognito ? (
            <p className="px-2 pb-1.5 text-xs text-muted-foreground">
              {resolve(INCOGNITO_SHARED_NOTE)}
            </p>
          ) : null}
        </MenuGroup>
        {canSwitch ? (
          <>
            <MenuSeparator />
            <MenuSub>
              <MenuSubTrigger>
                <T>Open with another account</T>
              </MenuSubTrigger>
              <MenuSubPopup>{profileItems(false)}</MenuSubPopup>
            </MenuSub>
            <MenuSub>
              <MenuSubTrigger>
                <T>Reopen with another account (replace tab)</T>
              </MenuSubTrigger>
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
              <span className="min-w-0 truncate">{gt`Allow third-party cookies on ${{ hostname }}`}</span>
            </MenuCheckboxItem>
            <p className="px-2 pb-1.5 text-xs text-muted-foreground">
              <T>Enable if sign-in or verification breaks, then reload.</T>
            </p>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
