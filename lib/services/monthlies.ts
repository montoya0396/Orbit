import { and, eq } from "drizzle-orm";

import { requireMembership } from "@/lib/spaces/membership";
import { fetchMonthlies } from "@/lib/spaces/queries/fetch-monthlies";
import {
  advanceNextDueOn,
  InvalidCalendarDateError,
  nextDueOnForDueDay,
} from "@/lib/calendar-date";
import type { OrbitDb, OrbitExecutor } from "@/lib/db/client";
import {
  monthly,
  section,
  space,
  type ActivityAction,
} from "@/lib/db/schema";
import { DomainError } from "@/lib/domain-error";
import {
  monthlyActivityChanges,
  recordActivity,
  type ActivityDetails,
  type ActivityFieldChange,
} from "@/lib/services/activity";
import { assertAssigneeIsMember } from "@/lib/services/assignees";

export type MonthlyErrorCode =
  | "INVALID_ASSIGNEE"
  | "INVALID_DUE_DAY"
  | "INVALID_TITLE"
  | "INVALID_UPDATE"
  | "MONTHLY_NOT_FOUND"
  | "MONTHLIES_SECTION_NOT_FOUND";

export class MonthlyError extends DomainError<MonthlyErrorCode> {
  readonly name = "MonthlyError";

  constructor(code: MonthlyErrorCode, message: string) {
    super(code, message);
  }
}

export interface MonthlyAccessInput {
  userId: string;
  spaceId: string;
}

export interface CreateMonthlyInput extends MonthlyAccessInput {
  title: string;
  body?: string;
  dueDayOfMonth: number;
  assigneeId?: string | null;
  /** Optional clock for next-due math; defaults to wall clock. */
  now?: Date;
}

export interface GetMonthlyInput extends MonthlyAccessInput {
  monthlyId: string;
}

export interface UpdateMonthlyInput extends GetMonthlyInput {
  title?: string;
  body?: string;
  dueDayOfMonth?: number;
  assigneeId?: string | null;
  /** Optional clock for next-due math; defaults to wall clock. */
  now?: Date;
}

type MonthlyRow = typeof monthly.$inferSelect;

/** Lists Monthlies in due-date order for a Space Member. */
export async function listMonthlies(
  db: OrbitDb,
  input: MonthlyAccessInput,
): Promise<MonthlyRow[]> {
  await requireMembership(db, { ...input, minimumRole: "read-only" });
  return fetchMonthlies(db, input.spaceId);
}

/** Gets one Monthly after confirming Space membership. */
export async function getMonthly(
  db: OrbitDb,
  input: GetMonthlyInput,
): Promise<MonthlyRow> {
  await requireMembership(db, { ...input, minimumRole: "read-only" });
  return findMonthly(db, input.spaceId, input.monthlyId);
}

/** Creates a Monthly in the Space's system Monthlies Section. */
export async function createMonthly(
  db: OrbitDb,
  input: CreateMonthlyInput,
): Promise<MonthlyRow> {
  await requireMembership(db, { ...input, minimumRole: "editor" });
  const title = normalizeMonthlyTitle(input.title);
  const dueDayOfMonth = validateDueDay(input.dueDayOfMonth);
  const monthliesSection = await findMonthliesSection(db, input.spaceId);
  const timezone = await findSpaceTimezone(db, input.spaceId);
  await assertAssigneeIsMember(
    db,
    input.spaceId,
    input.assigneeId,
    (message) => new MonthlyError("INVALID_ASSIGNEE", message),
  );

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(monthly)
      .values({
        spaceId: input.spaceId,
        sectionId: monthliesSection.id,
        sectionKind: "monthlies",
        title,
        body: input.body ?? "",
        dueDayOfMonth,
        nextDueOn: nextDueOnForDueDay(
          dueDayOfMonth,
          timezone,
          input.now ?? new Date(),
        ),
        assigneeId: input.assigneeId ?? null,
        createdBy: input.userId,
      })
      .returning();

    await recordMonthlyActivity(tx, input, created.id, "created", { title });
    return created;
  });
}

/** Updates Monthly fields while keeping it in Monthlies forever. */
export async function updateMonthly(
  db: OrbitDb,
  input: UpdateMonthlyInput,
): Promise<MonthlyRow> {
  await requireMembership(db, { ...input, minimumRole: "editor" });
  await findMonthly(db, input.spaceId, input.monthlyId);
  const updates: Partial<typeof monthly.$inferInsert> = {};

  if (input.title !== undefined) {
    updates.title = normalizeMonthlyTitle(input.title);
  }
  if (input.body !== undefined) {
    updates.body = input.body;
  }
  if (input.dueDayOfMonth !== undefined) {
    const dueDayOfMonth = validateDueDay(input.dueDayOfMonth);
    updates.dueDayOfMonth = dueDayOfMonth;
    const timezone = await findSpaceTimezone(db, input.spaceId);
    updates.nextDueOn = nextDueOnForDueDay(
      dueDayOfMonth,
      timezone,
      input.now ?? new Date(),
    );
  }
  if (input.assigneeId !== undefined) {
    await assertAssigneeIsMember(
      db,
      input.spaceId,
      input.assigneeId,
      (message) => new MonthlyError("INVALID_ASSIGNEE", message),
    );
    updates.assigneeId = input.assigneeId;
  }

  if (Object.keys(updates).length === 0) {
    throw new MonthlyError("INVALID_UPDATE", "Monthly update has no changes");
  }

  return db.transaction(async (tx) => {
    const current = await findMonthly(tx, input.spaceId, input.monthlyId);
    const [updated] = await tx
      .update(monthly)
      .set(updates)
      .where(
        and(
          eq(monthly.id, input.monthlyId),
          eq(monthly.spaceId, input.spaceId),
        ),
      )
      .returning();

    if (!updated) {
      throw new MonthlyError("MONTHLY_NOT_FOUND", "Monthly was not found");
    }

    const changes = await monthlyFieldChanges(tx, current, {
      title: updates.title,
      body: updates.body,
      dueDayOfMonth: updates.dueDayOfMonth,
      assigneeId: updates.assigneeId,
    });
    if (changes) {
      const assigneeOnly =
        Object.keys(changes).length === 1 && changes.assigneeId !== undefined;
      await recordMonthlyActivity(
        tx,
        input,
        updated.id,
        assigneeOnly ? "assigned" : "updated",
        { title: updated.title, changes },
      );
    }

    return updated;
  });
}

/** Deletes a Monthly from the Monthlies Section. */
export async function deleteMonthly(
  db: OrbitDb,
  input: GetMonthlyInput,
): Promise<MonthlyRow> {
  await requireMembership(db, { ...input, minimumRole: "editor" });

  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(monthly)
      .where(
        and(
          eq(monthly.id, input.monthlyId),
          eq(monthly.spaceId, input.spaceId),
        ),
      )
      .returning();

    if (!deleted) {
      throw new MonthlyError("MONTHLY_NOT_FOUND", "Monthly was not found");
    }

    await recordMonthlyActivity(tx, input, deleted.id, "deleted", {
      title: deleted.title,
    });
    return deleted;
  });
}

/**
 * Completes the current Monthly period and advances its next due date by one
 * calendar month, clamping authored days such as 31 to the month's last day.
 */
export async function completeMonthly(
  db: OrbitDb,
  input: GetMonthlyInput,
): Promise<MonthlyRow> {
  await requireMembership(db, { ...input, minimumRole: "editor" });

  return db.transaction(async (tx) => {
    const current = await findMonthly(tx, input.spaceId, input.monthlyId);
    let nextDueOn: string;
    try {
      nextDueOn = advanceNextDueOn(current.nextDueOn, current.dueDayOfMonth);
    } catch (error) {
      if (error instanceof InvalidCalendarDateError) {
        throw new MonthlyError(
          "MONTHLY_NOT_FOUND",
          "Monthly due date is invalid",
        );
      }
      throw error;
    }

    const [completed] = await tx
      .update(monthly)
      .set({
        nextDueOn,
        lastCompletedAt: new Date(),
        lastCompletedBy: input.userId,
      })
      .where(
        and(
          eq(monthly.id, input.monthlyId),
          eq(monthly.spaceId, input.spaceId),
        ),
      )
      .returning();

    if (!completed) {
      throw new MonthlyError("MONTHLY_NOT_FOUND", "Monthly was not found");
    }

    await recordMonthlyActivity(
      tx,
      input,
      completed.id,
      "completed",
      {
        title: completed.title,
        dueDayOfMonth: current.dueDayOfMonth,
        previousNextDueOn: current.nextDueOn,
        nextDueOn,
        previousLastCompletedAt: current.lastCompletedAt
          ? current.lastCompletedAt.toISOString()
          : null,
        previousLastCompletedBy: current.lastCompletedBy,
      },
      current.nextDueOn,
    );
    return completed;
  });
}

async function findMonthly(
  db: OrbitExecutor,
  spaceId: string,
  monthlyId: string,
): Promise<MonthlyRow> {
  const [result] = await db
    .select()
    .from(monthly)
    .where(and(eq(monthly.id, monthlyId), eq(monthly.spaceId, spaceId)))
    .limit(1);

  if (!result) {
    throw new MonthlyError("MONTHLY_NOT_FOUND", "Monthly was not found");
  }

  return result;
}

async function findMonthliesSection(
  db: OrbitDb,
  spaceId: string,
): Promise<typeof section.$inferSelect> {
  const [result] = await db
    .select()
    .from(section)
    .where(
      and(
        eq(section.spaceId, spaceId),
        eq(section.kind, "monthlies"),
        eq(section.isSystem, true),
      ),
    )
    .limit(1);

  if (!result) {
    throw new MonthlyError(
      "MONTHLIES_SECTION_NOT_FOUND",
      "The Space has no Monthlies Section",
    );
  }

  return result;
}

async function findSpaceTimezone(
  db: OrbitDb,
  spaceId: string,
): Promise<string> {
  const [result] = await db
    .select({ timezone: space.timezone })
    .from(space)
    .where(eq(space.id, spaceId))
    .limit(1);

  if (!result) {
    throw new MonthlyError("MONTHLIES_SECTION_NOT_FOUND", "Space was not found");
  }

  return result.timezone;
}

function normalizeMonthlyTitle(title: string): string {
  const normalized = title.trim();
  if (!normalized) {
    throw new MonthlyError("INVALID_TITLE", "Monthly title cannot be empty");
  }
  return normalized;
}

function validateDueDay(dueDayOfMonth: number): number {
  if (!Number.isInteger(dueDayOfMonth) || dueDayOfMonth < 1 || dueDayOfMonth > 31) {
    throw new MonthlyError(
      "INVALID_DUE_DAY",
      "Monthly due day must be an integer from 1 through 31",
    );
  }
  return dueDayOfMonth;
}

async function recordMonthlyActivity(
  executor: OrbitExecutor,
  input: { userId: string; spaceId: string },
  monthlyId: string,
  action: ActivityAction,
  details: ActivityDetails,
  period?: string,
): Promise<void> {
  await recordActivity(executor, {
    spaceId: input.spaceId,
    actorUserId: input.userId,
    entityType: "monthly",
    entityId: monthlyId,
    action,
    period,
    details,
  });
}

/**
 * Diff of supplied fields against the stored row. Unchanged fields are omitted.
 * Recomputed `nextDueOn` is not a change: a due day that already matches skips
 * Activity even when the stored next due date is rewritten.
 */
async function monthlyFieldChanges(
  executor: OrbitExecutor,
  current: MonthlyRow,
  supplied: Partial<
    Pick<MonthlyRow, "title" | "body" | "dueDayOfMonth" | "assigneeId">
  >,
): Promise<Record<string, ActivityFieldChange> | undefined> {
  return monthlyActivityChanges(executor, current, supplied);
}
