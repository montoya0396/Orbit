import { eq } from "drizzle-orm";

import type { OrbitDb } from "@/lib/db/client";
import { morningBriefPreference } from "@/lib/db/schema";
import { DomainError } from "@/lib/domain-error";
import { normalizeTimeZone } from "@/lib/timezone";

export type MorningBriefPreferenceErrorCode =
  | "INVALID_HOUR"
  | "INVALID_TIMEZONE";

export class MorningBriefPreferenceError extends DomainError<MorningBriefPreferenceErrorCode> {
  readonly name = "MorningBriefPreferenceError";

  constructor(code: MorningBriefPreferenceErrorCode, message: string) {
    super(code, message);
  }
}

/** The signed-in person's Morning brief clock. No row is off, with no hour yet. */
export interface MorningBriefSchedule {
  enabled: boolean;
  /** Local hour 0 through 23. Null until they choose one. */
  hour: number | null;
  /** IANA zone saved with the hour. Null until they choose one. */
  timeZone: string | null;
}

const OFF: MorningBriefSchedule = {
  enabled: false,
  hour: null,
  timeZone: null,
};

type ScheduleRow = {
  enabled: boolean;
  hour: number | null;
  timeZone: string | null;
};

export type SetMorningBriefScheduleInput =
  | { enabled: false }
  | { enabled: true; hour: number; timeZone: string };

function toSchedule(row: ScheduleRow): MorningBriefSchedule {
  return {
    enabled: row.enabled,
    hour: row.hour,
    timeZone: row.timeZone,
  };
}

/**
 * The Morning brief clock for this person.
 * No row means off. The id is the acting person: there is no Space and no
 * membership check, so a Read-only Member may read their own schedule.
 */
export async function getMorningBriefSchedule(
  db: OrbitDb,
  userId: string,
): Promise<MorningBriefSchedule> {
  const [preference] = await db
    .select({
      enabled: morningBriefPreference.enabled,
      hour: morningBriefPreference.hour,
      timeZone: morningBriefPreference.timeZone,
    })
    .from(morningBriefPreference)
    .where(eq(morningBriefPreference.userId, userId))
    .limit(1);

  return preference ? toSchedule(preference) : OFF;
}

/**
 * Stores this person's Morning brief clock and returns it.
 * Turning it on requires an hour from 0 through 23 and a usable IANA zone.
 * Turning it off keeps the hour and timezone. A later call updates the same row.
 * `updated_at` is maintained by the table trigger.
 */
export async function setMorningBriefSchedule(
  db: OrbitDb,
  userId: string,
  input: SetMorningBriefScheduleInput,
): Promise<MorningBriefSchedule> {
  if (!input.enabled) {
    const [existing] = await db
      .select({
        enabled: morningBriefPreference.enabled,
        hour: morningBriefPreference.hour,
        timeZone: morningBriefPreference.timeZone,
      })
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, userId))
      .limit(1);
    if (!existing) return OFF;

    const [stored] = await db
      .update(morningBriefPreference)
      .set({ enabled: false })
      .where(eq(morningBriefPreference.userId, userId))
      .returning({
        enabled: morningBriefPreference.enabled,
        hour: morningBriefPreference.hour,
        timeZone: morningBriefPreference.timeZone,
      });
    if (!stored) {
      throw new Error("Morning brief preference was not stored");
    }
    return toSchedule(stored);
  }

  if (!Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23) {
    throw new MorningBriefPreferenceError(
      "INVALID_HOUR",
      "Choose an hour from 12:00 AM through 11:00 PM",
    );
  }
  const timeZone = normalizeTimeZone(input.timeZone);
  if (!timeZone) {
    throw new MorningBriefPreferenceError(
      "INVALID_TIMEZONE",
      "The browser timezone could not be used",
    );
  }

  const [stored] = await db
    .insert(morningBriefPreference)
    .values({ userId, enabled: true, hour: input.hour, timeZone })
    .onConflictDoUpdate({
      target: morningBriefPreference.userId,
      set: { enabled: true, hour: input.hour, timeZone },
    })
    .returning({
      enabled: morningBriefPreference.enabled,
      hour: morningBriefPreference.hour,
      timeZone: morningBriefPreference.timeZone,
    });

  if (!stored) {
    throw new Error("Morning brief preference was not stored");
  }
  return toSchedule(stored);
}
