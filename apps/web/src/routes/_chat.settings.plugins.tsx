import { createFileRoute } from "@tanstack/react-router";

import { PluginsSettings } from "../cn/plugins/PluginsSettings.cn";

export const Route = createFileRoute("/_chat/settings/plugins")({ component: PluginsSettings });
