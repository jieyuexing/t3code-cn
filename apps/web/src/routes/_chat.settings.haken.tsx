import { createFileRoute } from "@tanstack/react-router";

import { CnHakenSettings } from "../cn/haken/CnHakenSettings.cn";

export const Route = createFileRoute("/_chat/settings/haken")({
  component: CnHakenSettings,
});
