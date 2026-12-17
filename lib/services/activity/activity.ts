import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { requireMembership } from "@/lib/spaces/membership";
import type { OrbitDb, OrbitExecutor } from "@/lib/db/client";
import {
  activity,
  user,
  type ActivityAction,
  type ActivityEntityType,
} from "@/lib/db/schema";

/** JSON value stored in an Activity field change. */
export type ActivityChangeValue = string | number | boolean | null;

export interface ActivityFieldChange {
  from: ActivityChangeValue;
  to: ActivityChangeValue;
  /** Snapshotted display name. Used when Assignee leaves the Space. */
  fromName?: string;
  toName?: string;
}

/**
 * Snapshot stored in `activity.details`. Optional keys are omitted when a
 * write does not use them. There is no database check constraint.
 */
export interface ActivityDetails {
  title: string;
  changes?: Record<string, ActivityFieldChange>;
  fromSectionId?: string;
  toSectionId?: string;
  fromSectionName?: string;
  toSectionName?: string;
  dueDayOfMonth?: number;
  previousNextDueOn?: string;
  nextDueOn?: string;
  previousLastCompletedAt?: string | null;
  previousLastCompletedBy?: string | null;
  /** Set on rows written because a Section was deleted. */
  cause?: "section_deleted";
  /** Name of the Section that caused a cascade delete. */
  sectionName?: string;
}

export interface RecordActivityInput {
  spaceId: string;
  actorUserId: string | null;
  entityType: ActivityEntityType;
  entityId: string;
  action: ActivityAction;
  /** Calendar date (`YYYY-MM-DD`). Set only for Monthly completion. */
  period?: string | null;
  details: ActivityDetails;
}

/**
 * Inserts one Activity row on the caller's client and returns its id.
 * Does not check membership and does not open a transaction; the caller
 * already did both.
 */
export async function recordActivity(
  executor: OrbitExecutor,
  input: RecordActivityInput,
): Promise<string> {
  const [inserted] = await executor
    .insert(activity)
    .values({
      spaceId: input.spaceId,
      actorUserId: input.actorUserId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      period: input.period ?? null,
      details: input.details,
    })
    .returning({ id: activity.id });

  if (!inserted) {
    throw new Error("Activity insert returned no row");
  }
  return inserted.id;
}

/** assigned when the only change is assigneeId; otherwise updated. */
export function activityUpdateAction(
  changes: Record<string, ActivityFieldChange>,
): "assigned" | "updated" {
  return Object.keys(changes).length === 1 && changes.assigneeId !== undefined
    ? "assigned"
    : "updated";
}

/**
 * Records an update Activity when there is at least one field change.
 * No-op when `changes` is undefined or empty. Does not check membership.
 */
export async function recordUpdateActivity(
  executor: OrbitExecutor,
  input: {
    spaceId: string;
    actorUserId: string;
    entityType: ActivityEntityType;
    entityId: string;
    title: string;
    changes: Record<string, ActivityFieldChange> | undefined;
  },
): Promise<void> {
  const { changes } = input;
  if (changes == null || Object.keys(changes).length === 0) return;

  await recordActivity(executor, {
    spaceId: input.spaceId,
    actorUserId: input.actorUserId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: activityUpdateAction(changes),
    details: { title: input.title, changes },
  });
}

/**
 * Records a created Activity. Does not check membership; the caller holds
 * the transaction.
 */
export async function recordCreatedActivity(
  executor: OrbitExecutor,
  input: {
    spaceId: string;
    actorUserId: string;
    entityType: ActivityEntityType;
    entityId: string;
    title: string;
  },
): Promise<void> {
  await recordActivity(executor, {
    spaceId: input.spaceId,
    actorUserId: input.actorUserId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: "created",
    details: { title: input.title },
  });
}

/**
 * Records a deleted Activity. Optional `cause` / `sectionName` support
 * Section cascade deletes. Does not check membership; the caller holds the
 * transaction.
 */
export async function recordDeletedActivity(
  executor: OrbitExecutor,
  input: {
    spaceId: string;
    actorUserId: string;
    entityType: ActivityEntityType;
    entityId: string;
    title: string;
    cause?: "section_deleted";
    sectionName?: string;
  },
): Promise<void> {
  const details: ActivityDetails = { title: input.title };
  if (input.cause !== undefined) details.cause = input.cause;
  if (input.sectionName !== undefined) details.sectionName = input.sectionName;

  await recordActivity(executor, {
    spaceId: input.spaceId,
    actorUserId: input.actorUserId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: "deleted",
    details,
  });
}

/**
 * Records a completed Activity for a Task or Monthly and returns its id.
 * Optional `period` and completion detail fields are for Monthlies. Does not
 * check membership; the caller holds the transaction.
 */
export async function recordCompletedActivity(
  executor: OrbitExecutor,
  input: {
    spaceId: string;
    actorUserId: string;
    entityType: ActivityEntityType;
    entityId: string;
    title: string;
    /** Calendar date (`YYYY-MM-DD`). Set for Monthly completion. */
    period?: string;
    dueDayOfMonth?: number;
    previousNextDueOn?: string;
    nextDueOn?: string;
    previousLastCompletedAt?: string | null;
    previousLastCompletedBy?: string | null;
  },
): Promise<string> {
  const details: ActivityDetails = { title: input.title };
  if (input.dueDayOfMonth !== undefined) {
    details.dueDayOfMonth = input.dueDayOfMonth;
  }
  if (input.previousNextDueOn !== undefined) {
    details.previousNextDueOn = input.previousNextDueOn;
  }
  if (input.nextDueOn !== undefined) details.nextDueOn = input.nextDueOn;
  if (input.previousLastCompletedAt !== undefined) {
    details.previousLastCompletedAt = input.previousLastCompletedAt;
  }
  if (input.previousLastCompletedBy !== undefined) {
    details.previousLastCompletedBy = input.previousLastCompletedBy;
  }

  return recordActivity(executor, {
    spaceId: input.spaceId,
    actorUserId: input.actorUserId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: "completed",
    period: input.period,
    details,
  });
}

/**
 * Marks every standing Task completion as undone, then records a reopened
 * Activity. Used so Morning brief and Activity reads stop treating those
 * rows as finished. Does not check membership; the caller holds the
 * transaction.
 */
export async function recordReopenedActivity(
  executor: OrbitExecutor,
  input: {
    spaceId: string;
    actorUserId: string;
    entityId: string;
    title: string;
    now?: Date;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  await executor
    .update(activity)
    .set({ undoneAt: now })
    .where(
      and(
        eq(activity.spaceId, input.spaceId),
        eq(activity.entityId, input.entityId),
        eq(activity.entityType, "task"),
        eq(activity.action, "completed"),
        isNull(activity.undoneAt),
      ),
    );
  await recordActivity(executor, {
    spaceId: input.spaceId,
    actorUserId: input.actorUserId,
    entityType: "task",
    entityId: input.entityId,
    action: "reopened",
    details: { title: input.title },
  });
}

/**
 * Records a moved Activity for a Task. Does not check membership; the caller
 * holds the transaction.
 */
export async function recordMovedActivity(
  executor: OrbitExecutor,
  input: {
    spaceId: string;
    actorUserId: string;
    entityId: string;
    title: string;
    fromSectionId: string;
    toSectionId: string;
    fromSectionName: string;
    toSectionName: string;
  },
): Promise<void> {
  await recordActivity(executor, {
    spaceId: input.spaceId,
    actorUserId: input.actorUserId,
    entityType: "task",
    entityId: input.entityId,
    action: "moved",
    details: {
      title: input.title,
      fromSectionId: input.fromSectionId,
      toSectionId: input.toSectionId,
      fromSectionName: input.fromSectionName,
      toSectionName: input.toSectionName,
    },
  });
}

/** Snapshots Assignee names from `user`. Clearing omits `toName`. */
export async function assigneeActivityChange(
  executor: OrbitExecutor,
  fromId: string | null,
  toId: string | null,
): Promise<ActivityFieldChange> {
  const ids = [fromId, toId].filter((id): id is string => id != null);
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const rows = await executor
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, ids));
    for (const row of rows) names.set(row.id, row.name);
  }

  const change: ActivityFieldChange = { from: fromId, to: toId };
  const fromName = fromId == null ? undefined : names.get(fromId);
  const toName = toId == null ? undefined : names.get(toId);
  if (fromName !== undefined) change.fromName = fromName;
  if (toName !== undefined) change.toName = toName;
  return change;
}

/** Diff of supplied fields against the stored row. Unchanged fields are omitted. */
export async function taskActivityChanges(
  executor: OrbitExecutor,
  current: { title: string; dueOn: string | null; assigneeId: string | null },
  supplied: Partial<{ title: string; dueOn: string | null; assigneeId: string | null }>,
): Promise<Record<string, ActivityFieldChange> | undefined> {
  const changes: Record<string, ActivityFieldChange> = {};

  if (supplied.title !== undefined && supplied.title !== current.title) {
    changes.title = { from: current.title, to: supplied.title };
  }
  if (supplied.dueOn !== undefined && supplied.dueOn !== current.dueOn) {
    changes.dueOn = { from: current.dueOn, to: supplied.dueOn };
  }
  if (
    supplied.assigneeId !== undefined &&
    supplied.assigneeId !== current.assigneeId
  ) {
    changes.assigneeId = await assigneeActivityChange(
      executor,
      current.assigneeId,
      supplied.assigneeId,
    );
  }

  return Object.keys(changes).length > 0 ? changes : undefined;
}

/**
 * Diff of supplied fields against the stored row. Unchanged fields are omitted.
 * Recomputed `nextDueOn` is not a change: a due day that already matches skips
 * Activity even when the stored next due date is rewritten.
 */
export async function monthlyActivityChanges(
  executor: OrbitExecutor,
  current: {
    title: string;
    body: string;
    dueDayOfMonth: number;
    assigneeId: string | null;
  },
  supplied: Partial<{
    title: string;
    body: string;
    dueDayOfMonth: number;
    assigneeId: string | null;
  }>,
): Promise<Record<string, ActivityFieldChange> | undefined> {
  const changes: Record<string, ActivityFieldChange> = {};

  if (supplied.title !== undefined && supplied.title !== current.title) {
    changes.title = { from: current.title, to: supplied.title };
  }
  if (supplied.body !== undefined && supplied.body !== current.body) {
    changes.body = { from: current.body, to: supplied.body };
  }
  if (
    supplied.dueDayOfMonth !== undefined &&
    supplied.dueDayOfMonth !== current.dueDayOfMonth
  ) {
    changes.dueDayOfMonth = {
      from: current.dueDayOfMonth,
      to: supplied.dueDayOfMonth,
    };
  }
  if (
    supplied.assigneeId !== undefined &&
    supplied.assigneeId !== current.assigneeId
  ) {
    changes.assigneeId = await assigneeActivityChange(
      executor,
      current.assigneeId,
      supplied.assigneeId,
    );
  }

  return Object.keys(changes).length > 0 ? changes : undefined;
}

/** Diff of supplied fields against the stored row. Unchanged fields are omitted. */
export function noteActivityChanges(
  current: { title: string; body: string },
  supplied: Partial<{ title: string; body: string }>,
): Record<string, ActivityFieldChange> | undefined {
  const changes: Record<string, ActivityFieldChange> = {};

  if (supplied.title !== undefined && supplied.title !== current.title) {
    changes.title = { from: current.title, to: supplied.title };
  }
  if (supplied.body !== undefined && supplied.body !== current.body) {
    changes.body = { from: current.body, to: supplied.body };
  }

  return Object.keys(changes).length > 0 ? changes : undefined;
}

const DEFAULT_ACTIVITY_LIMIT = 40;
const MAX_ACTIVITY_LIMIT = 100;

/** Keyset position. `createdAt` is UTC with microsecond precision. */
export interface ActivityCursor {
  createdAt: string;
  id: string;
}

/** One Activity row plus the actor's current name. A null actor has a null name. */
export interface ActivityEntry {
  id: string;
  spaceId: string;
  actorUserId: string | null;
  actorName: string | null;
  entityType: ActivityEntityType;
  entityId: string;
  action: ActivityAction;
  period: string | null;
  details: ActivityDetails;
  createdAt: string;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  nextCursor: ActivityCursor | null;
}

export interface ListActivityInput {
  userId: string;
  spaceId: string;
  limit?: number;
  cursor?: ActivityCursor;
}

export interface ListEntityActivityInput extends ListActivityInput {
  entityType: ActivityEntityType;
  entityId: string;
}

export interface ListMonthlyCompletionsInput extends ListActivityInput {
  monthlyId: string;
}

interface ActivityQuery {
  userId: string;
  spaceId: string;
  entityType?: ActivityEntityType;
  entityId?: string;
  action?: ActivityAction;
  limit?: number;
  cursor?: ActivityCursor;
}

/** Defaults to 40. Clamps to 1..100 so a direct caller cannot request an unbounded page. */
function clampActivityLimit(limit: number | undefined): number {
  if (limit == null || !Number.isFinite(limit)) return DEFAULT_ACTIVITY_LIMIT;
  const whole = Math.trunc(limit);
  if (whole < 1) return 1;
  return Math.min(whole, MAX_ACTIVITY_LIMIT);
}

/**
 * Rows strictly older than the cursor for `createdAt DESC, id DESC`.
 * Always combined with `spaceId`, so a cursor cannot cross Spaces.
 */
function olderThanCursor(cursor: ActivityCursor) {
  return sql`(${activity.createdAt}, ${activity.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`;
}

async function queryActivity(
  db: OrbitDb,
  query: ActivityQuery,
): Promise<ActivityPage> {
  await requireMembership(db, {
    userId: query.userId,
    spaceId: query.spaceId,
    minimumRole: "read-only",
  });

  const limit = clampActivityLimit(query.limit);
  const rows = await db
    .select({
      id: activity.id,
      spaceId: activity.spaceId,
      actorUserId: activity.actorUserId,
      actorName: user.name,
      entityType: activity.entityType,
      entityId: activity.entityId,
      action: activity.action,
      period: activity.period,
      details: activity.details,
      createdAt: sql<string>`to_char(${activity.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
        "createdAt",
      ),
    })
    .from(activity)
    .leftJoin(user, eq(user.id, activity.actorUserId))
    .where(
      and(
        eq(activity.spaceId, query.spaceId),
        // Undone completions (Monthly undo or Task reopen) are not history.
        isNull(activity.undoneAt),
        query.entityType
          ? eq(activity.entityType, query.entityType)
          : undefined,
        query.entityId ? eq(activity.entityId, query.entityId) : undefined,
        query.action ? eq(activity.action, query.action) : undefined,
        query.cursor ? olderThanCursor(query.cursor) : undefined,
      ),
    )
    .orderBy(desc(activity.createdAt), desc(activity.id))
    .limit(limit);

  const entries: ActivityEntry[] = rows.map((row) => ({
    id: row.id,
    spaceId: row.spaceId,
    actorUserId: row.actorUserId,
    actorName: row.actorName ?? null,
    entityType: row.entityType,
    entityId: row.entityId,
    action: row.action,
    period: row.period,
    details: row.details as ActivityDetails,
    createdAt: row.createdAt,
  }));
  const last = entries[entries.length - 1];
  return {
    entries,
    nextCursor:
      entries.length === limit && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
  };
}

/** Lists a Space's Activity, newest first. Any Member, including read-only, may read it. */
export async function listActivity(
  db: OrbitDb,
  input: ListActivityInput,
): Promise<ActivityPage> {
  return queryActivity(db, input);
}

/**
 * Lists one entity's Activity in the caller's Space.
 * A foreign entity id returns an empty page and does not throw.
 */
export async function listEntityActivity(
  db: OrbitDb,
  input: ListEntityActivityInput,
): Promise<ActivityPage> {
  return queryActivity(db, {
    userId: input.userId,
    spaceId: input.spaceId,
    entityType: input.entityType,
    entityId: input.entityId,
    limit: input.limit,
    cursor: input.cursor,
  });
}

/** Lists a Monthly's `completed` rows, newest first. */
export async function listMonthlyCompletions(
  db: OrbitDb,
  input: ListMonthlyCompletionsInput,
): Promise<ActivityPage> {
  return queryActivity(db, {
    userId: input.userId,
    spaceId: input.spaceId,
    entityType: "monthly",
    entityId: input.monthlyId,
    action: "completed",
    limit: input.limit,
    cursor: input.cursor,
  });
}
