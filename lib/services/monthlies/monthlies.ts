import { and, eq, gte, isNull, sql } from "drizzle-orm";

import { requireMembership } from "@/lib/spaces/membership";
import { fetchMonthlies } from "@/lib/spaces/queries/fetch-monthlies";
import {
  advanceNextDueOn,
  InvalidCalendarDateError,
  nextDueOnForDueDay,
} from "@/lib/calendar-date";
import type { OrbitDb, OrbitExecutor } from "@/lib/db/client";
import { activity, monthly, notificationLog, section, space } from "@/lib/db/schema";
import { MAX_BODY_LENGTH, MAX_TITLE_LENGTH } from "@/lib/content-limits";
import { DomainError } from "@/lib/domain-error";
import {
  monthlyActivityChanges,
  recordCompletedActivity,
  recordCreatedActivity,
  recordDeletedActivity,
  recordUpdateActivity,
  type ActivityDetails,
} from "@/lib/services/activity/activity";
import { assertAssigneeIsMember } from "@/lib/services/assignees/assignees";
import { reminderIdempotencyKey } from "@/lib/services/notifications/notifications";

/** Matches the undo toast. A completion this old cannot be undone. */
export const MONTHLY_UNDO_WINDOW_MS = 8_000;

export type MonthlyErrorCode =
  | "INVALID_ASSIGNEE"
  | "INVALID_BODY"
  | "INVALID_DUE_DAY"
  | "INVALID_TITLE"
  | "INVALID_UPDATE"
  | "MONTHLY_NOT_FOUND"
  | "MONTHLY_UNDO_CONFLICT"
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

export interface UndoMonthlyCompletionInput extends MonthlyAccessInput {
  activityId: string;
  /** Optional clock for the undo window; defaults to wall clock. */
  now?: Date;
}

/** The completed Monthly plus the Activity row that holds its undo snapshot. */
export interface CompletedMonthly {
  monthly: MonthlyRow;
  activityId: string;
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
  const body = normalizeMonthlyBody(input.body ?? "");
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
        body,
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

    await recordCreatedActivity(tx, {
      spaceId: input.spaceId,
      actorUserId: input.userId,
      entityType: "monthly",
      entityId: created.id,
      title,
    });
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
    updates.body = normalizeMonthlyBody(input.body);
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

    const changes = await monthlyActivityChanges(tx, current, {
      title: updates.title,
      body: updates.body,
      dueDayOfMonth: updates.dueDayOfMonth,
      assigneeId: updates.assigneeId,
    });
    await recordUpdateActivity(tx, {
      spaceId: input.spaceId,
      actorUserId: input.userId,
      entityType: "monthly",
      entityId: updated.id,
      title: updated.title,
      changes,
    });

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

    await recordDeletedActivity(tx, {
      spaceId: input.spaceId,
      actorUserId: input.userId,
      entityType: "monthly",
      entityId: deleted.id,
      title: deleted.title,
    });
    return deleted;
  });
}

/**
 * Completes the current Monthly period and advances its next due date by one
 * calendar month, clamping authored days such as 31 to the month's last day.
 * The Activity id is the undo handle. Its snapshot is the source of truth.
 */
export async function completeMonthly(
  db: OrbitDb,
  input: GetMonthlyInput,
): Promise<CompletedMonthly> {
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

    const activityId = await recordCompletedActivity(tx, {
      spaceId: input.spaceId,
      actorUserId: input.userId,
      entityType: "monthly",
      entityId: completed.id,
      title: completed.title,
      period: current.nextDueOn,
      dueDayOfMonth: current.dueDayOfMonth,
      previousNextDueOn: current.nextDueOn,
      nextDueOn,
      previousLastCompletedAt: current.lastCompletedAt
        ? current.lastCompletedAt.toISOString()
        : null,
      previousLastCompletedBy: current.lastCompletedBy,
    });
    return { monthly: completed, activityId };
  });
}

/**
 * Restores the Monthly fields stored on a completion Activity row.
 * Client dates are ignored. The snapshot is the source of truth, and the
 * Monthly updates only when `nextDueOn` is still the advanced value.
 */
export async function undoMonthlyCompletion(
  db: OrbitDb,
  input: UndoMonthlyCompletionInput,
): Promise<MonthlyRow> {
  await requireMembership(db, { ...input, minimumRole: "editor" });
  const now = input.now ?? new Date();

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(activity)
      .where(
        and(
          eq(activity.id, input.activityId),
          eq(activity.spaceId, input.spaceId),
        ),
      )
      .limit(1);

    if (
      !row ||
      row.entityType !== "monthly" ||
      row.action !== "completed"
    ) {
      throw new MonthlyError(
        "MONTHLY_NOT_FOUND",
        "Monthly completion was not found",
      );
    }

    if (row.undoneAt !== null || monthlyUndoExpired(row.createdAt, now)) {
      throw new MonthlyError(
        "MONTHLY_UNDO_CONFLICT",
        "Monthly completion can no longer be undone",
      );
    }

    const snapshot = readMonthlyUndoSnapshot(row.details);
    if (!snapshot) {
      throw new MonthlyError(
        "MONTHLY_NOT_FOUND",
        "Monthly completion was not found",
      );
    }

    const [restored] = await tx
      .update(monthly)
      .set({
        nextDueOn: snapshot.previousNextDueOn,
        lastCompletedAt: snapshot.previousLastCompletedAt,
        lastCompletedBy: snapshot.previousLastCompletedBy,
      })
      .where(
        and(
          eq(monthly.id, row.entityId),
          eq(monthly.spaceId, input.spaceId),
          eq(monthly.nextDueOn, snapshot.nextDueOn),
        ),
      )
      .returning();

    if (!restored) {
      const [existing] = await tx
        .select({ id: monthly.id })
        .from(monthly)
        .where(
          and(
            eq(monthly.id, row.entityId),
            eq(monthly.spaceId, input.spaceId),
          ),
        )
        .limit(1);
      if (!existing) {
        throw new MonthlyError("MONTHLY_NOT_FOUND", "Monthly was not found");
      }
      throw new MonthlyError(
        "MONTHLY_UNDO_CONFLICT",
        "Monthly completion can no longer be undone",
      );
    }

    const [marked] = await tx
      .update(activity)
      .set({ undoneAt: now })
      .where(
        and(
          eq(activity.id, row.id),
          eq(activity.spaceId, input.spaceId),
          isNull(activity.undoneAt),
        ),
      )
      .returning({ id: activity.id });

    if (!marked) {
      throw new MonthlyError(
        "MONTHLY_UNDO_CONFLICT",
        "Monthly completion can no longer be undone",
      );
    }

    const advancedPeriod = snapshot.nextDueOn.slice(0, 7);
    const idempotencyKey = reminderIdempotencyKey(
      "monthly_due",
      row.entityId,
      advancedPeriod,
    );
    // Same key lock as sendReminder, so this delete cannot remove another send.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${idempotencyKey})::bigint)`,
    );
    await tx
      .delete(notificationLog)
      .where(
        and(
          eq(notificationLog.spaceId, input.spaceId),
          eq(notificationLog.kind, "monthly_due"),
          eq(notificationLog.entityId, row.entityId),
          eq(notificationLog.period, advancedPeriod),
          eq(notificationLog.idempotencyKey, idempotencyKey),
          gte(notificationLog.sentAt, row.createdAt),
        ),
      );

    return restored;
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
  if (normalized.length > MAX_TITLE_LENGTH) {
    throw new MonthlyError(
      "INVALID_TITLE",
      `Monthly title must be at most ${MAX_TITLE_LENGTH} characters`,
    );
  }
  return normalized;
}

function normalizeMonthlyBody(body: string): string {
  if (body.length > MAX_BODY_LENGTH) {
    throw new MonthlyError(
      "INVALID_BODY",
      `Monthly body must be at most ${MAX_BODY_LENGTH} characters`,
    );
  }
  return body;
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

function monthlyUndoExpired(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= MONTHLY_UNDO_WINDOW_MS;
}

interface MonthlyUndoSnapshot {
  previousNextDueOn: string;
  nextDueOn: string;
  previousLastCompletedAt: Date | null;
  previousLastCompletedBy: string | null;
}

/** Reads the completion snapshot. Returns null when the row cannot be restored. */
function readMonthlyUndoSnapshot(details: unknown): MonthlyUndoSnapshot | null {
  if (details == null || typeof details !== "object" || Array.isArray(details)) {
    return null;
  }
  const record = details as ActivityDetails;
  if (
    !isCalendarDate(record.previousNextDueOn) ||
    !isCalendarDate(record.nextDueOn) ||
    !Object.prototype.hasOwnProperty.call(record, "previousLastCompletedAt") ||
    !Object.prototype.hasOwnProperty.call(record, "previousLastCompletedBy")
  ) {
    return null;
  }

  const completedBy = record.previousLastCompletedBy;
  if (completedBy !== null && typeof completedBy !== "string") return null;
  if (completedBy === "") return null;

  const completedAt = record.previousLastCompletedAt;
  if (completedAt === null) {
    return {
      previousNextDueOn: record.previousNextDueOn,
      nextDueOn: record.nextDueOn,
      previousLastCompletedAt: null,
      previousLastCompletedBy: completedBy,
    };
  }
  if (typeof completedAt !== "string") return null;
  const parsed = new Date(completedAt);
  if (Number.isNaN(parsed.getTime())) return null;

  return {
    previousNextDueOn: record.previousNextDueOn,
    nextDueOn: record.nextDueOn,
    previousLastCompletedAt: parsed,
    previousLastCompletedBy: completedBy,
  };
}

function isCalendarDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}
