import { createFileRoute } from "@tanstack/react-router";

import { InboxPage } from "../pluginHost/inbox/InboxPage";

export const Route = createFileRoute("/_chat/inbox")({
  component: InboxPage,
});
