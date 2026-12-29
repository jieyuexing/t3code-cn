import { createFileRoute } from "@tanstack/react-router";

import { HakenMeetingsPage } from "../cn/haken/HakenMeetingsPage.cn";

export const Route = createFileRoute("/_chat/meetings")({
  validateSearch: (search): { ref?: string } =>
    search.ref === undefined ? {} : { ref: typeof search.ref === "string" ? search.ref : "" },
  component: MeetingsRoute,
});

function MeetingsRoute() {
  const { ref } = Route.useSearch();
  return <HakenMeetingsPage key={ref ?? "list"} sourceToken={ref} />;
}
