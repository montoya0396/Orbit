import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MAX_BODY_LENGTH, MAX_TITLE_LENGTH } from "@/lib/content-limits";
import { createSpaceWithSystemSections } from "@/lib/db/seed";
import { activity, monthly, notificationLog, spaceMember } from "@/lib/db/schema";
import { reminderIdempotencyKey } from "@/lib/services/notifications/notifications";
import {
  completeMonthly,
  createMonthly,
  deleteMonthly,
  getMonthly,
  listMonthlies,
  MONTHLY_UNDO_WINDOW_MS,
  MonthlyError,
  undoMonthlyCompletion,
  updateMonthly,
} from "@/lib/services/monthlies/monthlies";

import { migrateTestDb, testDb, truncateAll } from "../../setup/db";
import { createUser } from "../../setup/fixtures";

describe("Monthly services", () => {
  beforeAll(migrateTestDb);
  beforeEach(truncateAll);

  async function seedSpace() {
    const owner = await createUser({ email: "owner@orbit.test" });
    const editor = await createUser({ email: "editor@orbit.test" });
    const readOnly = await createUser({ email: "read-only@orbit.test" });
    const assignee = await createUser({
      email: "assignee@orbit.test",
      name: "Assignee",
    });
    const outsider = await createUser({ email: "outsider@orbit.test" });
    const seeded = await createSpaceWithSystemSections(testDb, {
      name: "Home",
      timezone: "America/Chicago",
      ownerUserId: owner.id,
    });
    await testDb.insert(spaceMember).values([
      { spaceId: seeded.space.id, userId: editor.id, role: "editor" },
      { spaceId: seeded.space.id, userId: readOnly.id, role: "read-only" },
      { spaceId: seeded.space.id, userId: assignee.id, role: "read-only" },
    ]);

    return { owner, editor, readOnly, assignee, outsider, ...seeded };
  }

  async function activityFor(entityId: string) {
    return testDb
      .select()
      .from(activity)
      .where(eq(activity.entityId, entityId));
  }

  function addedActivity<T extends { id: string }>(before: T[], after: T[]) {
    const seen = new Set(before.map((row) => row.id));
    return after.filter((row) => !seen.has(row.id));
  }

  async function spaceActivity(spaceId: string) {
    return testDb.select().from(activity).where(eq(activity.spaceId, spaceId));
  }

  async function insertRent(
    seeded: Awaited<ReturnType<typeof seedSpace>>,
    overrides: Partial<typeof monthly.$inferInsert> = {},
  ) {
    const [created] = await testDb
      .insert(monthly)
      .values({
        spaceId: seeded.space.id,
        sectionId: seeded.sections.monthlies.id,
        sectionKind: "monthlies",
        title: "Rent",
        dueDayOfMonth: 31,
        nextDueOn: "2026-01-31",
        createdBy: seeded.editor.id,
        ...overrides,
      })
      .returning();
    return created;
  }

  async function completionRow(activityId: string) {
    const [row] = await testDb
      .select()
      .from(activity)
      .where(eq(activity.id, activityId));
    return row;
  }

  it("creates, lists, gets, updates, and deletes Monthlies", async () => {
    const { space, editor, readOnly, assignee } = await seedSpace();

    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: " Rent ",
      dueDayOfMonth: 15,
      assigneeId: assignee.id,
    });

    expect(created).toMatchObject({
      sectionKind: "monthlies",
      title: "Rent",
      dueDayOfMonth: 15,
      assigneeId: assignee.id,
      createdBy: editor.id,
    });
    expect(created.nextDueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await expect(
      listMonthlies(testDb, { userId: readOnly.id, spaceId: space.id }),
    ).resolves.toMatchObject([{ id: created.id, title: "Rent" }]);
    await expect(
      getMonthly(testDb, {
        userId: readOnly.id,
        spaceId: space.id,
        monthlyId: created.id,
      }),
    ).resolves.toMatchObject({ id: created.id });

    const updated = await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      title: "Mortgage",
      assigneeId: null,
    });
    expect(updated).toMatchObject({ title: "Mortgage", assigneeId: null });

    await expect(
      deleteMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: created.id,
      }),
    ).resolves.toMatchObject({ id: created.id });
    await expect(
      getMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: created.id,
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_NOT_FOUND" });
  });

  it("creates, defaults, updates, and clears plain-text Monthly bodies", async () => {
    const { space, editor, readOnly } = await seedSpace();
    const description = "First line\nSecond line <kept as plain text>";

    const described = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "Described",
      body: description,
      dueDayOfMonth: 10,
    });
    expect(described.body).toBe(description);

    await expect(
      getMonthly(testDb, {
        userId: readOnly.id,
        spaceId: space.id,
        monthlyId: described.id,
      }),
    ).resolves.toMatchObject({ body: description });

    const defaulted = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "No description",
      dueDayOfMonth: 20,
    });
    expect(defaulted.body).toBe("");

    const cleared = await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: described.id,
      body: "",
    });
    expect(cleared.body).toBe("");
  });

  it("completes a Monthly and clamps day 31 to the end of February", async () => {
    const { space, editor, sections } = await seedSpace();
    const [created] = await testDb
      .insert(monthly)
      .values({
        spaceId: space.id,
        sectionId: sections.monthlies.id,
        sectionKind: "monthlies",
        title: "Rent",
        dueDayOfMonth: 31,
        nextDueOn: "2026-01-31",
        createdBy: editor.id,
      })
      .returning();

    const { monthly: completed } = await completeMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
    });

    expect(completed.nextDueOn).toBe("2026-02-28");
    expect(completed.dueDayOfMonth).toBe(31);
    expect(completed.lastCompletedAt).toBeInstanceOf(Date);
    expect(completed.lastCompletedBy).toBe(editor.id);
  });

  it("advances a Monthly from December into January", async () => {
    const { space, editor, sections } = await seedSpace();
    const [created] = await testDb
      .insert(monthly)
      .values({
        spaceId: space.id,
        sectionId: sections.monthlies.id,
        sectionKind: "monthlies",
        title: "Insurance",
        dueDayOfMonth: 30,
        nextDueOn: "2026-12-30",
        createdBy: editor.id,
      })
      .returning();

    const { monthly: completed } = await completeMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
    });

    expect(completed.nextDueOn).toBe("2027-01-30");
  });

  it("allows changing the authored due day and recalculates the next due date", async () => {
    const { space, editor } = await seedSpace();
    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "Statement",
      dueDayOfMonth: 5,
    });

    const updated = await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      dueDayOfMonth: 31,
    });

    expect(updated.dueDayOfMonth).toBe(31);
    expect(updated.nextDueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("schedules a past due-day this month onto the next month", async () => {
    const { space, editor } = await seedSpace();
    // America/Chicago is behind UTC in March; pin wall time after the 15th locally.
    const now = new Date("2026-03-20T18:00:00.000Z");

    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "Past due day",
      dueDayOfMonth: 15,
      now,
    });

    expect(created.nextDueOn).toBe("2026-04-15");
  });

  it("clamps day 31 to the last day of the current short month on create", async () => {
    const { space, editor } = await seedSpace();
    const now = new Date("2026-02-10T18:00:00.000Z");

    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "End of February",
      dueDayOfMonth: 31,
      now,
    });

    expect(created.dueDayOfMonth).toBe(31);
    expect(created.nextDueOn).toBe("2026-02-28");
  });

  it("advances day 31 into leap-year February as the 29th", async () => {
    const { space, editor, sections } = await seedSpace();
    const [created] = await testDb
      .insert(monthly)
      .values({
        spaceId: space.id,
        sectionId: sections.monthlies.id,
        sectionKind: "monthlies",
        title: "Leap rent",
        dueDayOfMonth: 31,
        nextDueOn: "2028-01-31",
        createdBy: editor.id,
      })
      .returning();

    const { monthly: completed } = await completeMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
    });

    expect(completed.nextDueOn).toBe("2028-02-29");
  });

  it("rejects invalid due days, invalid assignees, and empty updates", async () => {
    const { space, editor, outsider } = await seedSpace();

    for (const dueDayOfMonth of [0, 32, 1.5]) {
      await expect(
        createMonthly(testDb, {
          userId: editor.id,
          spaceId: space.id,
          title: "Invalid",
          dueDayOfMonth,
        }),
      ).rejects.toMatchObject({ code: "INVALID_DUE_DAY" });
    }

    await expect(
      createMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        title: "Cross-space",
        dueDayOfMonth: 1,
        assigneeId: outsider.id,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ASSIGNEE" });

    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "No changes",
      dueDayOfMonth: 1,
    });
    await expect(
      updateMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: created.id,
      }),
    ).rejects.toMatchObject({ code: "INVALID_UPDATE" });
  });

  it("denies Monthly mutations to read-only Members", async () => {
    const { space, editor, readOnly } = await seedSpace();
    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "Protected",
      dueDayOfMonth: 1,
    });

    for (const action of [
      () =>
        createMonthly(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          title: "Nope",
          dueDayOfMonth: 1,
        }),
      () =>
        updateMonthly(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          monthlyId: created.id,
          title: "Nope",
        }),
      () =>
        completeMonthly(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          monthlyId: created.id,
        }),
      () =>
        undoMonthlyCompletion(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          activityId: randomUUID(),
        }),
      () =>
        deleteMonthly(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          monthlyId: created.id,
        }),
    ]) {
      await expect(action()).rejects.toMatchObject({
        code: "INSUFFICIENT_ROLE",
        status: 403,
      });
    }
  });

  it("rejects non-member reads and cross-Space Monthly lookups", async () => {
    const { space, editor, outsider } = await seedSpace();
    const otherOwner = await createUser({ email: "other-owner@orbit.test" });
    const other = await createSpaceWithSystemSections(testDb, {
      name: "Other",
      ownerUserId: otherOwner.id,
    });
    await testDb.insert(spaceMember).values({
      spaceId: other.space.id,
      userId: editor.id,
      role: "editor",
    });
    const otherMonthly = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: other.space.id,
      title: "Other Space Monthly",
      dueDayOfMonth: 10,
    });
    const homeMonthly = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "Home Monthly",
      dueDayOfMonth: 5,
    });

    await expect(
      listMonthlies(testDb, { userId: outsider.id, spaceId: space.id }),
    ).rejects.toMatchObject({ code: "NOT_MEMBER" });
    await expect(
      getMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: otherMonthly.id,
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_NOT_FOUND" });
    await expect(
      getMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: homeMonthly.id,
      }),
    ).resolves.toMatchObject({ id: homeMonthly.id });
  });

  it("keeps Monthly rows tied to the Monthlies Section", async () => {
    const { space, sections, editor } = await seedSpace();
    const [created] = await testDb
      .insert(monthly)
      .values({
        spaceId: space.id,
        sectionId: sections.monthlies.id,
        sectionKind: "monthlies",
        title: "Protected classification",
        dueDayOfMonth: 1,
        nextDueOn: "2026-08-01",
        createdBy: editor.id,
      })
      .returning();

    await expect(
      testDb
        .update(monthly)
        .set({ sectionId: sections.daily.id, sectionKind: "daily" })
        .where(eq(monthly.id, created.id)),
    ).rejects.toMatchObject({
      cause: { code: "23514", constraint: "monthly_section_kind_allowed" },
    });
  });

  it("exposes a structured Monthly error for invalid titles and over-max content", async () => {
    const { space, editor } = await seedSpace();

    await expect(
      createMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        title: " ",
        dueDayOfMonth: 1,
      }),
    ).rejects.toBeInstanceOf(MonthlyError);

    await expect(
      createMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        title: "t".repeat(MAX_TITLE_LENGTH + 1),
        dueDayOfMonth: 1,
      }),
    ).rejects.toMatchObject({ code: "INVALID_TITLE" });

    await expect(
      createMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        title: "Ok title",
        body: "b".repeat(MAX_BODY_LENGTH + 1),
        dueDayOfMonth: 1,
      }),
    ).rejects.toMatchObject({ code: "INVALID_BODY" });
  });

  it("records created Activity and nothing when create is denied", async () => {
    const { space, editor, readOnly, outsider } = await seedSpace();
    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "  Rent  ",
      dueDayOfMonth: 15,
    });

    const rows = await activityFor(created.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      spaceId: space.id,
      actorUserId: editor.id,
      entityType: "monthly",
      entityId: created.id,
      action: "created",
      period: null,
    });
    expect(rows[0]?.details).toEqual({ title: "Rent" });

    await expect(
      createMonthly(testDb, {
        userId: readOnly.id,
        spaceId: space.id,
        title: "Nope",
        dueDayOfMonth: 1,
      }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_ROLE" });
    await expect(
      createMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        title: "Stranger",
        dueDayOfMonth: 1,
        assigneeId: outsider.id,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ASSIGNEE" });
    for (const denied of [
      () =>
        updateMonthly(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          monthlyId: created.id,
          title: "Nope",
        }),
      () =>
        completeMonthly(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          monthlyId: created.id,
        }),
      () =>
        undoMonthlyCompletion(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          activityId: randomUUID(),
        }),
      () =>
        deleteMonthly(testDb, {
          userId: readOnly.id,
          spaceId: space.id,
          monthlyId: created.id,
        }),
    ]) {
      await expect(denied()).rejects.toMatchObject({ code: "INSUFFICIENT_ROLE" });
    }
    expect(await spaceActivity(space.id)).toEqual(rows);

    const otherOwner = await createUser({ email: "other-owner@orbit.test" });
    const other = await createSpaceWithSystemSections(testDb, {
      name: "Other",
      ownerUserId: otherOwner.id,
    });
    await testDb.insert(spaceMember).values({
      spaceId: other.space.id,
      userId: editor.id,
      role: "editor",
    });
    const otherMonthly = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: other.space.id,
      title: "Other rent",
      dueDayOfMonth: 4,
    });
    const otherRows = await activityFor(otherMonthly.id);
    expect(otherRows).toHaveLength(1);
    expect(otherRows[0]?.spaceId).toBe(other.space.id);

    await expect(
      updateMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: otherMonthly.id,
        title: "Hijack",
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_NOT_FOUND" });
    await expect(
      completeMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: otherMonthly.id,
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_NOT_FOUND" });
    await expect(
      deleteMonthly(testDb, {
        userId: editor.id,
        spaceId: space.id,
        monthlyId: otherMonthly.id,
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_NOT_FOUND" });

    expect(await activityFor(otherMonthly.id)).toEqual(otherRows);
    expect(await spaceActivity(space.id)).toEqual(rows);
    expect(
      (await spaceActivity(space.id)).some((row) => row.entityId === otherMonthly.id),
    ).toBe(false);
  });

  it("records assigned or updated only when stored Monthly values change", async () => {
    const { space, editor, assignee } = await seedSpace();
    const now = new Date("2026-11-09T18:00:00.000Z");
    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "Rent",
      dueDayOfMonth: 15,
      now,
    });
    expect(created.nextDueOn).toBe("2026-11-15");

    const assigned = await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      assigneeId: assignee.id,
    });
    expect(assigned.assigneeId).toBe(assignee.id);
    const assignedRows = (await activityFor(created.id)).filter(
      (row) => row.action === "assigned",
    );
    expect(assignedRows).toHaveLength(1);
    expect(assignedRows[0]).toMatchObject({
      actorUserId: editor.id,
      entityType: "monthly",
      entityId: created.id,
      period: null,
    });
    expect(assignedRows[0]?.details).toEqual({
      title: "Rent",
      changes: {
        assigneeId: { from: null, to: assignee.id, toName: "Assignee" },
      },
    });

    const beforeTitle = await activityFor(created.id);
    const retitled = await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      title: "  Mortgage  ",
    });
    expect(retitled.title).toBe("Mortgage");
    const titleRows = addedActivity(beforeTitle, await activityFor(created.id));
    expect(titleRows).toHaveLength(1);
    expect(titleRows[0]).toMatchObject({
      action: "updated",
      actorUserId: editor.id,
    });
    expect(titleRows[0]?.details).toEqual({
      title: "Mortgage",
      changes: { title: { from: "Rent", to: "Mortgage" } },
    });

    const beforeBoth = await activityFor(created.id);
    await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      title: "Lease",
      assigneeId: null,
    });
    const bothRows = addedActivity(beforeBoth, await activityFor(created.id));
    expect(bothRows).toHaveLength(1);
    expect(bothRows[0]).toMatchObject({ action: "updated", actorUserId: editor.id });
    expect(bothRows[0]?.details).toEqual({
      title: "Lease",
      changes: {
        title: { from: "Mortgage", to: "Lease" },
        assigneeId: { from: assignee.id, to: null, fromName: "Assignee" },
      },
    });
    expect(bothRows.filter((row) => row.action === "assigned")).toEqual([]);

    const beforeSame = await activityFor(created.id);
    await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      title: "Lease",
      body: "",
      assigneeId: null,
      dueDayOfMonth: 15,
      now,
    });
    await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      title: "  Lease  ",
    });
    expect(await activityFor(created.id)).toEqual(beforeSame);

    await testDb
      .update(monthly)
      .set({ nextDueOn: "2020-01-15" })
      .where(eq(monthly.id, created.id));
    const beforeDue = await activityFor(created.id);
    const recomputed = await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      dueDayOfMonth: 15,
      now,
    });
    expect(recomputed.dueDayOfMonth).toBe(15);
    expect(recomputed.nextDueOn).toBe("2026-11-15");
    expect(await activityFor(created.id)).toEqual(beforeDue);

    const changed = await updateMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
      dueDayOfMonth: 20,
      now,
    });
    expect(changed.nextDueOn).toBe("2026-11-20");
    const dueRows = addedActivity(beforeDue, await activityFor(created.id));
    expect(dueRows).toHaveLength(1);
    expect(dueRows[0]).toMatchObject({ action: "updated", actorUserId: editor.id });
    expect(dueRows[0]?.details).toEqual({
      title: "Lease",
      changes: { dueDayOfMonth: { from: 15, to: 20 } },
    });
  });

  it("records each Monthly completion without overwriting the previous row", async () => {
    const { space, sections, owner, editor } = await seedSpace();
    const [created] = await testDb
      .insert(monthly)
      .values({
        spaceId: space.id,
        sectionId: sections.monthlies.id,
        sectionKind: "monthlies",
        title: "Rent",
        dueDayOfMonth: 31,
        nextDueOn: "2026-01-31",
        createdBy: owner.id,
      })
      .returning();

    const first = await completeMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
    });
    expect(first.monthly.nextDueOn).toBe("2026-02-28");
    expect(first.monthly.lastCompletedBy).toBe(editor.id);
    expect(first.activityId).toEqual(expect.any(String));

    const firstRows = await activityFor(created.id);
    expect(firstRows).toHaveLength(1);
    expect(first.activityId).toBe(firstRows[0]?.id);
    expect(firstRows[0]).toMatchObject({
      spaceId: space.id,
      actorUserId: editor.id,
      entityType: "monthly",
      entityId: created.id,
      action: "completed",
      period: "2026-01-31",
    });
    expect(firstRows[0]?.details).toEqual({
      title: "Rent",
      dueDayOfMonth: 31,
      previousNextDueOn: "2026-01-31",
      nextDueOn: "2026-02-28",
      previousLastCompletedAt: null,
      previousLastCompletedBy: null,
    });

    const second = await completeMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
    });
    expect(second.monthly.nextDueOn).toBe("2026-03-31");
    expect(second.activityId).not.toBe(first.activityId);

    const completions = await testDb
      .select()
      .from(activity)
      .where(
        and(eq(activity.entityId, created.id), eq(activity.action, "completed")),
      )
      .orderBy(desc(activity.createdAt), desc(activity.id));
    expect(completions.map((row) => row.period)).toEqual([
      "2026-02-28",
      "2026-01-31",
    ]);
    expect(completions[1]).toEqual(firstRows[0]);
    expect(completions[0]).toMatchObject({
      spaceId: space.id,
      actorUserId: editor.id,
      entityType: "monthly",
      entityId: created.id,
      action: "completed",
      period: "2026-02-28",
    });
    expect(completions[0]?.details).toEqual({
      title: "Rent",
      dueDayOfMonth: 31,
      previousNextDueOn: "2026-02-28",
      nextDueOn: "2026-03-31",
      previousLastCompletedAt: first.monthly.lastCompletedAt?.toISOString() ?? null,
      previousLastCompletedBy: editor.id,
    });
  });

  it("restores the previous due date and completion record inside the undo window", async () => {
    const seeded = await seedSpace();
    const priorAt = new Date("2025-12-31T18:00:00.000Z");
    const created = await insertRent(seeded, {
      lastCompletedAt: priorAt,
      lastCompletedBy: seeded.owner.id,
    });

    const completed = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    expect(completed.activityId).toEqual(expect.any(String));
    expect(completed.monthly.nextDueOn).toBe("2026-02-28");
    expect(completed.monthly.lastCompletedBy).toBe(seeded.editor.id);

    const completion = await completionRow(completed.activityId);
    const now = new Date(completion.createdAt.getTime() + MONTHLY_UNDO_WINDOW_MS - 1);
    const restored = await undoMonthlyCompletion(testDb, {
      userId: seeded.owner.id,
      spaceId: seeded.space.id,
      activityId: completed.activityId,
      now,
    });

    expect(restored.nextDueOn).toBe("2026-01-31");
    expect(restored.lastCompletedBy).toBe(seeded.owner.id);
    expect(restored.lastCompletedAt?.toISOString()).toBe(priorAt.toISOString());
    expect(restored.dueDayOfMonth).toBe(31);

    const marked = await completionRow(completed.activityId);
    expect(marked.undoneAt).toEqual(now);
    expect(marked.details).toEqual(completion.details);

    const fresh = await insertRent(seeded, { title: "First time" });
    const firstCompletion = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: fresh.id,
    });
    const firstRow = await completionRow(firstCompletion.activityId);
    const cleared = await undoMonthlyCompletion(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      activityId: firstCompletion.activityId,
      now: new Date(firstRow.createdAt.getTime() + 1_000),
    });
    expect(cleared.nextDueOn).toBe("2026-01-31");
    expect(cleared.lastCompletedAt).toBeNull();
    expect(cleared.lastCompletedBy).toBeNull();

    await expect(
      undoMonthlyCompletion(testDb, {
        userId: seeded.editor.id,
        spaceId: seeded.space.id,
        activityId: firstCompletion.activityId,
        now: new Date(firstRow.createdAt.getTime() + 1_000),
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_UNDO_CONFLICT" });
    const [stillCleared] = await testDb
      .select()
      .from(monthly)
      .where(eq(monthly.id, fresh.id));
    expect(stillCleared.nextDueOn).toBe("2026-01-31");
    expect(stillCleared.lastCompletedAt).toBeNull();
    expect(stillCleared.lastCompletedBy).toBeNull();
  });

  it("conflicts when a second completion has already advanced the Monthly", async () => {
    const seeded = await seedSpace();
    const created = await insertRent(seeded);
    const first = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    const second = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    const secondRow = await completionRow(second.activityId);
    const now = new Date(secondRow.createdAt.getTime() + 1_000);

    await expect(
      undoMonthlyCompletion(testDb, {
        userId: seeded.editor.id,
        spaceId: seeded.space.id,
        activityId: first.activityId,
        now,
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_UNDO_CONFLICT" });

    const [stillAdvanced] = await testDb
      .select()
      .from(monthly)
      .where(eq(monthly.id, created.id));
    expect(stillAdvanced.nextDueOn).toBe("2026-03-31");
    expect((await completionRow(first.activityId)).undoneAt).toBeNull();

    const restored = await undoMonthlyCompletion(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      activityId: second.activityId,
      now,
    });
    expect(restored.nextDueOn).toBe("2026-02-28");
    expect(restored.lastCompletedBy).toBe(seeded.editor.id);
    expect(restored.lastCompletedAt?.toISOString()).toBe(
      first.monthly.lastCompletedAt?.toISOString(),
    );
    expect((await completionRow(second.activityId)).undoneAt).toEqual(now);
  });

  it("conflicts when updateMonthly has changed the due day", async () => {
    const seeded = await seedSpace();
    const created = await insertRent(seeded);
    const completed = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    const completion = await completionRow(completed.activityId);
    const updated = await updateMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
      dueDayOfMonth: 15,
      now: new Date("2026-03-20T18:00:00.000Z"),
    });
    expect(updated.nextDueOn).toBe("2026-04-15");

    await expect(
      undoMonthlyCompletion(testDb, {
        userId: seeded.editor.id,
        spaceId: seeded.space.id,
        activityId: completed.activityId,
        now: new Date(completion.createdAt.getTime() + 1_000),
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_UNDO_CONFLICT" });

    const [row] = await testDb
      .select()
      .from(monthly)
      .where(eq(monthly.id, created.id));
    expect(row.nextDueOn).toBe("2026-04-15");
    expect(row.dueDayOfMonth).toBe(15);
    expect((await completionRow(completed.activityId)).undoneAt).toBeNull();
  });

  it("conflicts when the completion is 8 seconds old", async () => {
    const seeded = await seedSpace();
    const created = await insertRent(seeded);
    const completed = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    const completion = await completionRow(completed.activityId);
    const now = new Date(completion.createdAt.getTime() + MONTHLY_UNDO_WINDOW_MS);

    await expect(
      undoMonthlyCompletion(testDb, {
        userId: seeded.editor.id,
        spaceId: seeded.space.id,
        activityId: completed.activityId,
        now,
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_UNDO_CONFLICT" });

    const [row] = await testDb
      .select()
      .from(monthly)
      .where(eq(monthly.id, created.id));
    expect(row.nextDueOn).toBe("2026-02-28");
    expect((await completionRow(completed.activityId)).undoneAt).toBeNull();
  });

  it("rejects Monthly undo from a read-only Member", async () => {
    const seeded = await seedSpace();
    const created = await insertRent(seeded);
    const completed = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });

    await expect(
      undoMonthlyCompletion(testDb, {
        userId: seeded.readOnly.id,
        spaceId: seeded.space.id,
        activityId: completed.activityId,
      }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_ROLE", status: 403 });

    const [row] = await testDb
      .select()
      .from(monthly)
      .where(eq(monthly.id, created.id));
    expect(row.nextDueOn).toBe("2026-02-28");
    expect((await completionRow(completed.activityId)).undoneAt).toBeNull();
  });

  it("does not undo a completion from another Space", async () => {
    const seeded = await seedSpace();
    const other = await createSpaceWithSystemSections(testDb, {
      name: "Other",
      ownerUserId: seeded.owner.id,
    });
    await testDb.insert(spaceMember).values({
      spaceId: other.space.id,
      userId: seeded.editor.id,
      role: "editor",
    });
    const [created] = await testDb
      .insert(monthly)
      .values({
        spaceId: other.space.id,
        sectionId: other.sections.monthlies.id,
        sectionKind: "monthlies",
        title: "Other rent",
        dueDayOfMonth: 31,
        nextDueOn: "2026-01-31",
        createdBy: seeded.editor.id,
      })
      .returning();
    const completed = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: other.space.id,
      monthlyId: created.id,
    });

    await expect(
      undoMonthlyCompletion(testDb, {
        userId: seeded.editor.id,
        spaceId: seeded.space.id,
        activityId: completed.activityId,
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_NOT_FOUND" });

    const [row] = await testDb
      .select()
      .from(monthly)
      .where(eq(monthly.id, created.id));
    expect(row.nextDueOn).toBe("2026-02-28");
    expect((await completionRow(completed.activityId)).undoneAt).toBeNull();
  });

  it("returns not found when the Monthly was deleted during the undo window", async () => {
    const seeded = await seedSpace();
    const created = await insertRent(seeded);
    const completed = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    await deleteMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    const completion = await completionRow(completed.activityId);

    await expect(
      undoMonthlyCompletion(testDb, {
        userId: seeded.editor.id,
        spaceId: seeded.space.id,
        activityId: completed.activityId,
        now: new Date(completion.createdAt.getTime() + 1_000),
      }),
    ).rejects.toMatchObject({ code: "MONTHLY_NOT_FOUND" });
    expect((await completionRow(completed.activityId)).undoneAt).toBeNull();
  });

  it("deletes only the advanced-period reminder logged at or after completion", async () => {
    const seeded = await seedSpace();
    const created = await insertRent(seeded);
    const completed = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: created.id,
    });
    const completion = await completionRow(completed.activityId);
    const advancedPeriod = "2026-02";
    const completedPeriod = "2026-01";

    await testDb.insert(notificationLog).values([
      {
        spaceId: seeded.space.id,
        kind: "monthly_due",
        entityId: created.id,
        period: completedPeriod,
        recipientUserId: seeded.editor.id,
        recipientEmail: seeded.editor.email,
        idempotencyKey: reminderIdempotencyKey(
          "monthly_due",
          created.id,
          completedPeriod,
        ),
        sentAt: new Date(completion.createdAt.getTime() + 5_000),
      },
      {
        spaceId: seeded.space.id,
        kind: "monthly_due",
        entityId: created.id,
        period: advancedPeriod,
        recipientUserId: seeded.editor.id,
        recipientEmail: seeded.editor.email,
        idempotencyKey: reminderIdempotencyKey(
          "monthly_due",
          created.id,
          advancedPeriod,
        ),
        sentAt: completion.createdAt,
      },
    ]);

    const keptEarly = await insertRent(seeded, { title: "Earlier send" });
    const earlyCompletion = await completeMonthly(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      monthlyId: keptEarly.id,
    });
    const earlyRow = await completionRow(earlyCompletion.activityId);
    await testDb.insert(notificationLog).values({
      spaceId: seeded.space.id,
      kind: "monthly_due",
      entityId: keptEarly.id,
      period: advancedPeriod,
      recipientUserId: seeded.editor.id,
      recipientEmail: seeded.editor.email,
      idempotencyKey: reminderIdempotencyKey(
        "monthly_due",
        keptEarly.id,
        advancedPeriod,
      ),
      sentAt: new Date(earlyRow.createdAt.getTime() - 1_000),
    });

    await undoMonthlyCompletion(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      activityId: completed.activityId,
      now: new Date(completion.createdAt.getTime() + 1_000),
    });
    await undoMonthlyCompletion(testDb, {
      userId: seeded.editor.id,
      spaceId: seeded.space.id,
      activityId: earlyCompletion.activityId,
      now: new Date(earlyRow.createdAt.getTime() + 1_000),
    });

    const logs = await testDb
      .select()
      .from(notificationLog)
      .where(eq(notificationLog.spaceId, seeded.space.id));
    expect(logs.map((row) => row.idempotencyKey).sort()).toEqual(
      [
        reminderIdempotencyKey("monthly_due", created.id, completedPeriod),
        reminderIdempotencyKey("monthly_due", keptEarly.id, advancedPeriod),
      ].sort(),
    );
  });

  it("keeps deleted Activity after the Monthly row is gone", async () => {
    const { space, editor } = await seedSpace();
    const created = await createMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      title: "Throw away",
      dueDayOfMonth: 3,
    });

    const deleted = await deleteMonthly(testDb, {
      userId: editor.id,
      spaceId: space.id,
      monthlyId: created.id,
    });
    expect(deleted.id).toBe(created.id);
    expect(
      await testDb.select().from(monthly).where(eq(monthly.id, created.id)),
    ).toEqual([]);

    const rows = await activityFor(created.id);
    expect(rows.map((row) => row.action).sort()).toEqual(["created", "deleted"]);
    expect(rows.find((row) => row.action === "deleted")).toMatchObject({
      spaceId: space.id,
      actorUserId: editor.id,
      entityType: "monthly",
      entityId: created.id,
      action: "deleted",
      period: null,
      details: { title: "Throw away" },
    });
  });
});
