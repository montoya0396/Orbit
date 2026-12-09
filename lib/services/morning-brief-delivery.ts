import { and, asc, eq } from "drizzle-orm";

import { writeMorningBriefMessage } from "@/lib/ai/morning-brief";
import {
  calendarDateInTimeZone,
  formatCalendarDate,
  hourInTimeZone,
} from "@/lib/calendar-date";
import type { OrbitDb } from "@/lib/db/client";
import {
  morningBriefPreference,
  morningBriefSend,
  user,
} from "@/lib/db/schema";
import { sendMorningBriefEmail } from "@/lib/email/templates/morning-brief";

import { buildMorningBrief } from "./morning-brief";
import { getMorningBriefSchedule } from "./morning-brief-preference";

/**
 * User ids whose Morning brief is on. The cron lists these in one step, then
 * delivers each person in their own step.
 */
export async function listEnabledMorningBriefUserIds(
  db: OrbitDb,
): Promise<string[]> {
  const rows = await db
    .select({ userId: morningBriefPreference.userId })
    .from(morningBriefPreference)
    .where(eq(morningBriefPreference.enabled, true))
    .orderBy(asc(morningBriefPreference.userId));
  return rows.map((row) => row.userId);
}

/**
 * Sends one person's Morning brief when the saved hour has arrived and this
 * local day has not been sent. No membership check: the cron has no session.
 *
 * A null brief writes nothing, so a later hour can still send. When every
 * model try fails, `model_skipped` is committed before the mailer. The
 * message text is not stored. `sent_at` is written only after the mailer
 * returns, including a skip. A thrown mailer leaves `sent_at` null.
 */
export async function deliverMorningBrief(
  db: OrbitDb,
  userId: string,
  now: Date,
): Promise<void> {
  const schedule = await getMorningBriefSchedule(db, userId);
  if (
    !schedule.enabled ||
    schedule.hour === null ||
    schedule.timeZone === null ||
    schedule.timeZone.length === 0
  ) {
    return;
  }

  const [person] = await db
    .select({ email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!person) return;

  const { hour, timeZone } = schedule;
  if (hourInTimeZone(now, timeZone) < hour) return;

  const day = formatCalendarDate(calendarDateInTimeZone(now, timeZone));
  const existing = await findSend(db, userId, day);
  if (existing?.sentAt) return;

  const brief = await buildMorningBrief(db, userId, now);
  if (!brief) return;

  let message: string | null;
  if (existing?.modelSkipped) {
    message = null;
  } else {
    const result = await writeMorningBriefMessage({
      dueToday: brief.dueToday,
      overdue: brief.overdue,
    });
    message = result.message;
    if (message === null) {
      await commitModelSkipped(db, userId, day, result.reason ?? "rejected");
    }
  }

  await sendMorningBriefEmail({
    to: person.email,
    userId,
    day,
    brief,
    message,
  });

  await commitSentAt(db, userId, day, now);
}

async function findSend(db: OrbitDb, userId: string, day: string) {
  const [row] = await db
    .select({
      modelSkipped: morningBriefSend.modelSkipped,
      sentAt: morningBriefSend.sentAt,
    })
    .from(morningBriefSend)
    .where(
      and(eq(morningBriefSend.userId, userId), eq(morningBriefSend.day, day)),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Each marker commits on its own. The mailer stays outside both transactions
 * so a thrown send cannot roll `model_skipped` back.
 */
async function commitModelSkipped(
  db: OrbitDb,
  userId: string,
  day: string,
  reason: string,
): Promise<void> {
  const modelSkipReason = reason.slice(0, 32);
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(morningBriefSend)
      .values({ userId, day, modelSkipped: true, modelSkipReason })
      .onConflictDoUpdate({
        target: [morningBriefSend.userId, morningBriefSend.day],
        set: { modelSkipped: true, modelSkipReason },
      })
      .returning({ userId: morningBriefSend.userId });
    if (!saved) {
      throw new Error("Morning brief send was not recorded");
    }
  });
}

async function commitSentAt(
  db: OrbitDb,
  userId: string,
  day: string,
  sentAt: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(morningBriefSend)
      .values({ userId, day, sentAt })
      .onConflictDoUpdate({
        target: [morningBriefSend.userId, morningBriefSend.day],
        set: { sentAt },
      })
      .returning({ userId: morningBriefSend.userId });
    if (!saved) {
      throw new Error("Morning brief send was not recorded");
    }
  });
}
