import { and, asc, eq, sql } from "drizzle-orm";

import { requireMembership } from "@/lib/spaces/membership";
import type { OrbitDb } from "@/lib/db/client";
import {
  DEFAULT_SPACE_TIMEZONE,
  createSpaceWithSystemSections,
} from "@/lib/db/seed";
import { space, spaceMember, type SpaceRole } from "@/lib/db/schema";
import { MAX_NAME_LENGTH } from "@/lib/content-limits";
import { DomainError } from "@/lib/domain-error";
import { normalizeTimeZone } from "@/lib/timezone";

export type SpaceErrorCode =
  | "INVALID_NAME"
  | "INVALID_TIMEZONE"
  | "LAST_SPACE"
  | "PERSONAL_SPACE"
  | "SPACE_NOT_FOUND";

export class SpaceError extends DomainError<SpaceErrorCode> {
  readonly name = "SpaceError";

  constructor(code: SpaceErrorCode, message: string) {
    super(code, message);
  }
}

export interface CreateSpaceServiceInput {
  userId: string;
  name: string;
  /** IANA zone; UTC is used when the creator does not provide one. */
  timezone?: string;
}

export interface SpaceAccessInput {
  userId: string;
  spaceId: string;
}

export interface UpdateSpaceTimezoneInput extends SpaceAccessInput {
  timezone: string;
}

export interface RenameSpaceInput extends SpaceAccessInput {
  name: string;
}

/** One membership-scoped row for the all-Spaces directory. */
export interface SpaceDirectoryEntry {
  id: string;
  name: string;
  timezone: string;
  isPersonal: boolean;
  /** The caller's role in this Space (Viewer role, not every Member). */
  role: SpaceRole;
  /** Total Members of the Space, including the Viewer. */
  memberCount: number;
}

/**
 * Own Personal Space first, then createdAt ascending, then id ascending.
 * Own means isPersonal and createdBy is this user. Another person's
 * Personal Space stays with the other Spaces, in creation order.
 */
function spaceListOrder(userId: string) {
  const ownPersonalFirst = sql`
    case
      when ${space.isPersonal} = true and ${space.createdBy} = ${userId} then 0
      else 1
    end
  `;
  return [asc(ownPersonalFirst), asc(space.createdAt), asc(space.id)] as const;
}

/**
 * Lists only Spaces where the caller is a Member. The caller's own Personal
 * Space (isPersonal and created by them) comes first, then createdAt
 * ascending (oldest first), then id ascending.
 */
export async function listSpaces(
  db: OrbitDb,
  userId: string,
): Promise<(typeof space.$inferSelect)[]> {
  const rows = await db
    .select({ space })
    .from(space)
    .innerJoin(spaceMember, eq(spaceMember.spaceId, space.id))
    .where(eq(spaceMember.userId, userId))
    .orderBy(...spaceListOrder(userId));

  return rows.map((row) => row.space);
}

/**
 * Membership-scoped directory read model: each Space the Viewer belongs to,
 * with their role and the Space's total Member count. The Viewer's own
 * Personal Space (isPersonal and created by them) comes first, then
 * createdAt ascending (oldest first), then id ascending.
 */
export async function listSpaceDirectoryEntries(
  db: OrbitDb,
  userId: string,
): Promise<SpaceDirectoryEntry[]> {
  return db
    .select({
      id: space.id,
      name: space.name,
      timezone: space.timezone,
      isPersonal: space.isPersonal,
      role: spaceMember.role,
      memberCount: sql<number>`(
        select count(*)::int
        from ${spaceMember} as members
        where members.space_id = ${space.id}
      )`.mapWith(Number),
    })
    .from(space)
    .innerJoin(
      spaceMember,
      and(
        eq(spaceMember.spaceId, space.id),
        eq(spaceMember.userId, userId),
      ),
    )
    .orderBy(...spaceListOrder(userId));
}

/** Gets a Space after confirming the caller is a Member of it. */
export async function getSpace(
  db: OrbitDb,
  input: SpaceAccessInput,
): Promise<typeof space.$inferSelect> {
  await requireMembership(db, { ...input, minimumRole: "read-only" });

  const [result] = await db
    .select()
    .from(space)
    .where(eq(space.id, input.spaceId))
    .limit(1);

  if (!result) {
    throw new SpaceError("SPACE_NOT_FOUND", "Space was not found");
  }

  return result;
}

/** Creates a Space with its system Sections and makes the caller its Owner. */
export async function createSpace(
  db: OrbitDb,
  input: CreateSpaceServiceInput,
): Promise<typeof space.$inferSelect> {
  const name = normalizeSpaceName(input.name);
  const timezone = resolveTimeZone(input.timezone);
  const seeded = await createSpaceWithSystemSections(db, {
    name,
    timezone,
    ownerUserId: input.userId,
  });

  return seeded.space;
}

/** Updates the Space timezone. Only the Owner may change Space settings. */
export async function updateSpaceTimezone(
  db: OrbitDb,
  input: UpdateSpaceTimezoneInput,
): Promise<typeof space.$inferSelect> {
  await requireMembership(db, { ...input, minimumRole: "owner" });
  const timezone = resolveTimeZone(input.timezone, true);

  const [updated] = await db
    .update(space)
    .set({ timezone })
    .where(eq(space.id, input.spaceId))
    .returning();

  if (!updated) {
    throw new SpaceError("SPACE_NOT_FOUND", "Space was not found");
  }

  return updated;
}

/** Renames a Space. Only the Owner may rename; the Personal Space cannot. */
export async function renameSpace(
  db: OrbitDb,
  input: RenameSpaceInput,
): Promise<typeof space.$inferSelect> {
  await requireMembership(db, { ...input, minimumRole: "owner" });
  const name = normalizeSpaceName(input.name);

  const [updated] = await db
    .update(space)
    .set({ name })
    .where(and(eq(space.id, input.spaceId), eq(space.isPersonal, false)))
    .returning();

  if (!updated) {
    throw new SpaceError(
      "PERSONAL_SPACE",
      "The Personal Space cannot be renamed",
    );
  }

  return updated;
}

/**
 * Deletes a Space when the Owner has another Space to keep.
 *
 * The Owner's membership rows are locked while checking the guard so two
 * concurrent deletes cannot both pass a last-Space check for the same user.
 * The Personal Space cannot be deleted (LAST_SPACE wins when it is also last).
 */
export async function deleteSpace(
  db: OrbitDb,
  input: SpaceAccessInput,
): Promise<typeof space.$inferSelect> {
  await requireMembership(db, { ...input, minimumRole: "owner" });

  return db.transaction(async (tx) => {
    const memberships = await tx
      .select({ id: spaceMember.id })
      .from(spaceMember)
      .where(eq(spaceMember.userId, input.userId))
      .for("update");

    if (memberships.length <= 1) {
      throw new SpaceError(
        "LAST_SPACE",
        "The Owner cannot delete their last remaining Space",
      );
    }

    const [deleted] = await tx
      .delete(space)
      .where(and(eq(space.id, input.spaceId), eq(space.isPersonal, false)))
      .returning();

    if (!deleted) {
      throw new SpaceError(
        "PERSONAL_SPACE",
        "The Personal Space cannot be deleted",
      );
    }

    return deleted;
  });
}

function normalizeSpaceName(name: string): string {
  const normalized = name.trim();
  if (!normalized) {
    throw new SpaceError("INVALID_NAME", "Space name cannot be empty");
  }
  if (normalized.length > MAX_NAME_LENGTH) {
    throw new SpaceError(
      "INVALID_NAME",
      `Space name must be at most ${MAX_NAME_LENGTH} characters`,
    );
  }
  return normalized;
}

function resolveTimeZone(
  timezone: string | undefined,
  required = false,
): string {
  const normalized = normalizeTimeZone(
    required ? timezone : timezone ?? DEFAULT_SPACE_TIMEZONE,
  );
  if (!normalized) {
    throw new SpaceError(
      "INVALID_TIMEZONE",
      "Space timezone must be a valid IANA timezone",
    );
  }
  return normalized;
}
