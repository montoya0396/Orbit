import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { morningBriefPreference } from "@/lib/db/schema";
import {
  getMorningBriefSchedule,
  setMorningBriefSchedule,
} from "@/lib/services/morning-brief/preference";

import { expectPostgresConstraint } from "../../setup/assertions";
import { testDb, truncateAll } from "../../setup/db";
import { createUser } from "../../setup/fixtures";

const CHICAGO = {
  enabled: true as const,
  hour: 7,
  timeZone: "America/Chicago",
};

describe("Morning brief preference", () => {
  beforeEach(truncateAll);

  it("reads off when the person has no row", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await expect(getMorningBriefSchedule(testDb, person.id)).resolves.toEqual({
      enabled: false,
      hour: null,
      timeZone: null,
    });

    const rows = await testDb.select().from(morningBriefPreference);
    expect(rows).toEqual([]);
  });

  it("stores the chosen hour and browser timezone when turned on", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await expect(
      setMorningBriefSchedule(testDb, person.id, CHICAGO),
    ).resolves.toEqual(CHICAGO);
    await expect(getMorningBriefSchedule(testDb, person.id)).resolves.toEqual(
      CHICAGO,
    );

    const rows = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, person.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.enabled).toBe(true);
    expect(rows[0]?.hour).toBe(7);
    expect(rows[0]?.timeZone).toBe("America/Chicago");
  });

  it("keeps the hour and timezone when turned off", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await setMorningBriefSchedule(testDb, person.id, CHICAGO);
    const [inserted] = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, person.id));

    await expect(
      setMorningBriefSchedule(testDb, person.id, { enabled: false }),
    ).resolves.toEqual({
      enabled: false,
      hour: 7,
      timeZone: "America/Chicago",
    });

    const rows = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, person.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.enabled).toBe(false);
    expect(rows[0]?.hour).toBe(7);
    expect(rows[0]?.timeZone).toBe("America/Chicago");
    expect(rows[0]?.createdAt).toEqual(inserted?.createdAt);
  });

  it("uses the kept hour when turned on again and stores the new timezone", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await setMorningBriefSchedule(testDb, person.id, CHICAGO);
    await setMorningBriefSchedule(testDb, person.id, { enabled: false });

    await expect(
      setMorningBriefSchedule(testDb, person.id, {
        enabled: true,
        hour: 8,
        timeZone: "America/New_York",
      }),
    ).resolves.toEqual({
      enabled: true,
      hour: 8,
      timeZone: "America/New_York",
    });
  });

  it("rejects an hour outside 0 through 23 and an unusable timezone", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await expect(
      setMorningBriefSchedule(testDb, person.id, {
        enabled: true,
        hour: 24,
        timeZone: "America/Chicago",
      }),
    ).rejects.toMatchObject({ code: "INVALID_HOUR" });
    await expect(
      setMorningBriefSchedule(testDb, person.id, {
        enabled: true,
        hour: 7,
        timeZone: "Not/AZone",
      }),
    ).rejects.toMatchObject({ code: "INVALID_TIMEZONE" });

    const rows = await testDb.select().from(morningBriefPreference);
    expect(rows).toEqual([]);
  });

  it("does not create or change another person's row", async () => {
    const first = await createUser({ email: "first@orbit.test" });
    const second = await createUser({ email: "second@orbit.test" });

    await setMorningBriefSchedule(testDb, first.id, CHICAGO);

    await expect(getMorningBriefSchedule(testDb, second.id)).resolves.toEqual({
      enabled: false,
      hour: null,
      timeZone: null,
    });

    await setMorningBriefSchedule(testDb, second.id, {
      enabled: true,
      hour: 9,
      timeZone: "UTC",
    });
    await setMorningBriefSchedule(testDb, first.id, { enabled: false });

    await expect(getMorningBriefSchedule(testDb, first.id)).resolves.toEqual({
      enabled: false,
      hour: 7,
      timeZone: "America/Chicago",
    });
    await expect(getMorningBriefSchedule(testDb, second.id)).resolves.toEqual({
      enabled: true,
      hour: 9,
      timeZone: "UTC",
    });
  });

  it("rejects a stored hour outside 0 through 23", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await expectPostgresConstraint(
      testDb.insert(morningBriefPreference).values({
        userId: person.id,
        enabled: true,
        hour: 24,
        timeZone: "UTC",
      }),
      "23514",
      "morning_brief_preference_schedule",
    );
  });
});
