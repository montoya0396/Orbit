import { getDb } from "@/lib/db/client";
import {
  deliverMorningBrief,
  listEnabledMorningBriefUserIds,
} from "@/lib/services/morning-brief/delivery";

import { inngest } from "./client";

/**
 * Hourly Morning brief. One step lists enabled people. Each person is a
 * separate step, with the clock read inside it, so a retry does not rerun
 * anyone else. Model tries stay inside that step.
 */
export const sendMorningBriefs = inngest.createFunction(
  { id: "send-morning-briefs", triggers: { cron: "0 * * * *" } },
  async ({ step }) => {
    const userIds = await step.run("list-enabled", () =>
      listEnabledMorningBriefUserIds(getDb()),
    );

    for (const userId of userIds) {
      await step.run(`deliver:${userId}`, async () => {
        await deliverMorningBrief(getDb(), userId, new Date());
        return { userId };
      });
    }

    return { listed: userIds.length };
  },
);
