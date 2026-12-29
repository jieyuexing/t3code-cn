import type { DesktopHakenBridge } from "@t3tools/contracts/hakenDesktop.cn";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { isElectron } from "~/env";
import { useNavigateToMainApp } from "~/components/sidebar/mainAppLocation";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { useHakenDesktopCopy } from "./copy.cn";
import { isHakenDesktopSupported } from "./hakenDesktop.logic";
import { HakenMeetingsWorkspace } from "./HakenMeetingsWorkspace.cn";
import { parseMeetingSourceToken } from "./meetingQuote.logic";

export function HakenMeetingsPage({ sourceToken }: { readonly sourceToken: string | undefined }) {
  const host = useAtomValue(hostEnvironmentIdAtom);
  const bridge = isHakenDesktopSupported() ? window.desktopBridge?.haken : undefined;
  return <HakenMeetingsSurface bridge={bridge} host={host} sourceToken={sourceToken} />;
}

export function HakenMeetingsSurface({
  bridge,
  host,
  sourceToken,
}: {
  readonly bridge: DesktopHakenBridge | undefined;
  readonly host: string | null;
  readonly sourceToken: string | undefined;
}) {
  const copy = useHakenDesktopCopy();
  const gt = useGT();
  const navigate = useNavigate();
  const goBack = useNavigateToMainApp();
  const source = parseMeetingSourceToken(sourceToken);

  return (
    <SidebarInset
      {...workspaceAreaProps("meetings", 1, copy.tabMeetings)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <div className="[-webkit-app-region:no-drag]">
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={() => void goBack()}
            aria-label={gt`Back`}
          >
            <ArrowLeftIcon />
          </Button>
        </div>
        <h1 className="truncate text-sm font-semibold">{copy.tabMeetings}</h1>
      </WorkspacePageHeader>
      <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="expanded" className="@container">
          {bridge ? (
            <>
              {sourceToken !== undefined ? (
                <div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void navigate({ to: "/meetings", search: {}, replace: true })}
                  >
                    <ArrowLeftIcon />
                    {copy.backToMeetingList}
                  </Button>
                  {!source ? (
                    <p role="alert" className="mt-2 text-sm text-destructive">
                      {copy.invalidMeetingLink}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <HakenMeetingsWorkspace
                key={host ?? "host-pending"}
                bridge={bridge}
                copy={copy}
                host={host}
                source={source}
              />
            </>
          ) : (
            <Alert>
              <AlertTitle>{copy.unsupportedTitle}</AlertTitle>
              <AlertDescription>{copy.unsupportedDescription}</AlertDescription>
            </Alert>
          )}
        </WorkspacePageContainer>
      </div>
    </SidebarInset>
  );
}
