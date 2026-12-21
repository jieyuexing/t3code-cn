import type { DirectFeedTarget } from "~/browser/companion/types.cn";

import { JIRA_FEED_ID } from "./jiraFeed.logic";

export const JIRA_TARGET: DirectFeedTarget = { kind: "direct-feed", feedId: JIRA_FEED_ID };
