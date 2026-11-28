import { eq } from "drizzle-orm";

import type { OrbitDb } from "@/lib/db/client";
import { morningBriefPreference } from "@/lib/db/schema";

/**
 * Whether this person wants the Morning brief.
 * No row means off. The id is the acting person: there is no Space and no
 * membership check, so a Read-only Member may read their own switch.
 */
export async function getMorningBriefEnabled(
  db: OrbitDb,
  userId: string,
): Promise<boolean> {
  const [preference] = await db
    .select({ enabled: morningBriefPreference.enabled })
    .from(morningBriefPreference)
    .where(eq(morningBriefPreference.userId, userId))
    .limit(1);

  return preference?.enabled ?? false;
}

/**
 * Stores whether this person wants the Morning brief and returns that value.
 * The id is the acting person. A later call updates the same row.
 * `updated_at` is maintained by the table trigger.
 */
export async function setMorningBriefEnabled(
  db: OrbitDb,
  userId: string,
  enabled: boolean,
): Promise<boolean> {
  const [stored] = await db
    .insert(morningBriefPreference)
    .values({ userId, enabled })
    .onConflictDoUpdate({
      target: morningBriefPreference.userId,
      set: { enabled },
    })
    .returning({ enabled: morningBriefPreference.enabled });

  if (!stored) {
    throw new Error("Morning brief preference was not stored");
  }

  return stored.enabled;
}
