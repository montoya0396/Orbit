import { and, eq } from "drizzle-orm";

import type { OrbitDb } from "@/lib/db/client";
import { space } from "@/lib/db/schema";
import {
  DEFAULT_SPACE_TIMEZONE,
  createSpaceWithSystemSections,
} from "@/lib/db/seed";
import { listSpaces } from "@/lib/services/spaces/spaces";

export const PERSONAL_SPACE_NAME = "Personal";

export interface EnsurePersonalSpaceInput {
  userId: string;
  /** Creator's IANA zone; falls back to UTC when unknown (ADR 0003). */
  timezone?: string;
}

export interface PersonalSpaceResult {
  spaceId: string;
  created: boolean;
}

async function findPersonalSpaceId(
  db: OrbitDb,
  userId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: space.id })
    .from(space)
    .where(and(eq(space.createdBy, userId), eq(space.isPersonal, true)))
    .limit(1);
  return row?.id;
}

/**
 * Gives a user their Personal Space with Daily and Monthlies when a verified
 * session is created (spec §4). A user has at most one: a later call returns
 * the existing Space, and a concurrent create adopts the row the unique index
 * kept.
 */
export async function ensurePersonalSpace(
  db: OrbitDb,
  input: EnsurePersonalSpaceInput,
): Promise<PersonalSpaceResult> {
  const existing = await findPersonalSpaceId(db, input.userId);
  if (existing) return { spaceId: existing, created: false };

  try {
    const seeded = await createSpaceWithSystemSections(db, {
      name: PERSONAL_SPACE_NAME,
      timezone: input.timezone ?? DEFAULT_SPACE_TIMEZONE,
      ownerUserId: input.userId,
      isPersonal: true,
    });
    return { spaceId: seeded.space.id, created: true };
  } catch (error) {
    // Concurrent first requests both try to create; the partial unique index
    // on space lets exactly one through and the loser adopts it.
    const raced = await findPersonalSpaceId(db, input.userId);
    if (raced) return { spaceId: raced, created: false };
    throw error;
  }
}

/**
 * Returns the first listed membership. Under list order that is the user's
 * own Personal Space when they still belong to it. Throws when they have no
 * membership.
 */
export async function resolveEntrySpace(
  db: OrbitDb,
  userId: string,
): Promise<string> {
  const [entry] = await listSpaces(db, userId);
  if (!entry) throw new Error("No Space membership");
  return entry.id;
}
