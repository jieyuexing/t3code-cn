import { createFileRoute } from "@tanstack/react-router";

import { CnAssistantSettings } from "../cn/CnAssistantSettings";

export const Route = createFileRoute("/_chat/settings/assistant")({
  component: CnAssistantSettings,
});
