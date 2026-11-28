import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { morningBriefPreference } from "@/lib/db/schema";
import {
  getMorningBriefEnabled,
  setMorningBriefEnabled,
} from "@/lib/services/morning-brief-preference";

import { testDb, truncateAll } from "../setup/db";
import { createUser } from "../setup/fixtures";

describe("Morning brief preference", () => {
  beforeEach(truncateAll);

  it("reads false when the person has no row", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await expect(getMorningBriefEnabled(testDb, person.id)).resolves.toBe(
      false,
    );

    const rows = await testDb.select().from(morningBriefPreference);
    expect(rows).toEqual([]);
  });

  it("inserts a row when turned on and reads back true", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await expect(setMorningBriefEnabled(testDb, person.id, true)).resolves.toBe(
      true,
    );
    await expect(getMorningBriefEnabled(testDb, person.id)).resolves.toBe(true);

    const rows = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, person.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.enabled).toBe(true);
    expect(rows[0]?.userId).toBe(person.id);
  });

  it("updates that same row when turned off", async () => {
    const person = await createUser({ email: "brief@orbit.test" });

    await setMorningBriefEnabled(testDb, person.id, true);
    const [inserted] = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, person.id));

    await expect(
      setMorningBriefEnabled(testDb, person.id, false),
    ).resolves.toBe(false);

    const rows = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, person.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.enabled).toBe(false);
    expect(rows[0]?.userId).toBe(person.id);
    expect(rows[0]?.createdAt).toEqual(inserted?.createdAt);
    await expect(getMorningBriefEnabled(testDb, person.id)).resolves.toBe(
      false,
    );
  });

  it("does not create or change another person's row", async () => {
    const first = await createUser({ email: "first@orbit.test" });
    const second = await createUser({ email: "second@orbit.test" });

    await setMorningBriefEnabled(testDb, first.id, true);

    await expect(getMorningBriefEnabled(testDb, second.id)).resolves.toBe(
      false,
    );
    const secondRows = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, second.id));
    expect(secondRows).toEqual([]);

    await setMorningBriefEnabled(testDb, second.id, true);
    await expect(setMorningBriefEnabled(testDb, first.id, false)).resolves.toBe(
      false,
    );

    await expect(getMorningBriefEnabled(testDb, first.id)).resolves.toBe(false);
    await expect(getMorningBriefEnabled(testDb, second.id)).resolves.toBe(true);

    const secondAfter = await testDb
      .select()
      .from(morningBriefPreference)
      .where(eq(morningBriefPreference.userId, second.id));
    expect(secondAfter).toHaveLength(1);
    expect(secondAfter[0]?.enabled).toBe(true);
  });
});
